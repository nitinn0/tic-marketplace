import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomBytes, randomInt } from 'node:crypto';

import { AUDIT_ACTIONS, AUDIT_ENTITIES } from '../../common/audit/audit-actions.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { OrganizationAccessService } from '../rbac/services/organization-access.service.js';
import { PermissionResolverService } from '../rbac/services/permission-resolver.service.js';
import { isRoleCompatibleWithOrganization } from '../rbac/utils/role-scope.util.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { VerifyEmailDto } from './dto/verify-email.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { RequestEmailChangeDto } from './dto/request-email-change.dto.js';
import { ConfirmEmailChangeDto } from './dto/confirm-email-change.dto.js';
import { MailService } from '../../common/mail/mail.service.js';

type PublicUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
  phone: string | null;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  termsAcceptedAt: Date | null;
  lastLoginAt: Date | null;
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly organizationAccess: OrganizationAccessService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async register(dto: RegisterDto) {
    const existingUser = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
    });

    if (existingUser) {
      throw new BadRequestException('User with this email already exists');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    const user = await this.prisma.user.create({
      data: {
        email: dto.email.toLowerCase(),
        firstName: dto.firstName,
        lastName: dto.lastName,
        phone: dto.phone,
        passwordHash,
        status: 'ACTIVE',
      },
    });

    const tokens = await this.createTokens(user.id, user.email);
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    return {
      user: this.publicUser(user),
      ...tokens,
    };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isValidPassword = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isValidPassword) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('User account is not active');
    }

    const tokens = await this.createTokens(user.id, user.email);
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return {
      user: this.publicUser(user),
      ...tokens,
    };
  }

  async refresh(refreshToken: string) {
    const token = await this.validateRefreshToken(refreshToken);
    const user = await this.prisma.user.findUnique({
      where: { id: token.userId },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Invalid session');
    }

    const newTokens = await this.createTokens(user.id, user.email);
    const replacementToken = await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: await this.hashRefreshToken(newTokens.refreshToken),
        expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 7),
      },
    });

    await this.prisma.refreshToken.update({
      where: { id: token.id },
      data: {
        revokedAt: new Date(),
        replacedBy: replacementToken.id,
      },
    });

    return {
      user: this.publicUser(user),
      accessToken: newTokens.accessToken,
      refreshToken: newTokens.refreshToken,
      expiresIn: this.configService.get<number>('JWT_EXPIRES_IN') ?? 900,
    };
  }

  async logout(refreshToken: string) {
    try {
      const token = await this.validateRefreshToken(refreshToken, false);
      if (token && !token.revokedAt) {
        await this.prisma.refreshToken.update({
          where: { id: token.id },
          data: { revokedAt: new Date() },
        });
      }
    } catch {
      // Expired or unknown tokens are already unusable. Sign-out must still succeed.
    }

    return { success: true };
  }

  async verifyEmail(dto: VerifyEmailDto) {
    return { message: 'Email verification not implemented yet', ...dto };
  }

  async requestEmailChange(requestUser: { sub: string }, dto: RequestEmailChangeDto) {
    const user = await this.prisma.user.findUnique({ where: { id: requestUser.sub } });
    if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
      throw new UnauthorizedException('User not found');
    }

    await this.assertCanChangeEmail(user.id);

    const pendingApproval = await this.prisma.emailChangeToken.findFirst({
      where: { userId: user.id, status: 'PENDING_APPROVAL' },
      orderBy: { createdAt: 'desc' },
    });
    if (pendingApproval) {
      throw new BadRequestException(
        'You already have an email change request waiting for super admin approval',
      );
    }

    const newEmail = dto.newEmail.toLowerCase().trim();
    if (newEmail === user.email.toLowerCase()) {
      throw new BadRequestException('New email must be different from your current email');
    }

    const passwordValid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordValid) {
      throw new BadRequestException('Current password is incorrect');
    }

    const existing = await this.prisma.user.findUnique({ where: { email: newEmail } });
    if (existing) {
      throw new BadRequestException('An account with this email already exists');
    }

    const otp = String(randomInt(100000, 1000000));
    const otpHash = await bcrypt.hash(otp, 12);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await this.prisma.$transaction([
      this.prisma.emailChangeToken.updateMany({
        where: { userId: user.id, status: 'OTP_PENDING' },
        data: { status: 'CANCELLED', usedAt: new Date() },
      }),
      this.prisma.emailChangeToken.create({
        data: {
          userId: user.id,
          currentEmail: user.email,
          newEmail,
          otpHash,
          expiresAt,
          status: 'OTP_PENDING',
        },
      }),
    ]);

    await this.mail.send({
      to: newEmail,
      subject: 'Confirm your new TIC Marketplace email',
      text: `Your email change code is ${otp}. It expires in 10 minutes.\nAfter you enter the code, a platform super admin must approve the change.\n`,
      html: `<p>Your email change code is <strong>${otp}</strong>.</p><p>It expires in 10 minutes.</p><p>After you enter the code, a platform super admin must approve the change.</p>`,
    });

    return {
      message: 'A verification code has been sent to your new email address.',
      ...(process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
    };
  }

  async confirmEmailChange(requestUser: { sub: string }, dto: ConfirmEmailChangeDto) {
    const user = await this.prisma.user.findUnique({ where: { id: requestUser.sub } });
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('User not found');
    }

    await this.assertCanChangeEmail(user.id);

    const candidates = await this.prisma.emailChangeToken.findMany({
      where: {
        userId: user.id,
        status: 'OTP_PENDING',
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

    let matched: (typeof candidates)[number] | null = null;
    for (const candidate of candidates) {
      if (await bcrypt.compare(dto.otp, candidate.otpHash)) {
        matched = candidate;
        break;
      }
    }
    if (!matched) {
      throw new BadRequestException('This verification code is invalid or has expired');
    }

    const pending = matched;
    const taken = await this.prisma.user.findUnique({ where: { email: pending.newEmail } });
    if (taken && taken.id !== user.id) {
      throw new BadRequestException('An account with this email already exists');
    }

    const request = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.emailChangeToken.update({
        where: { id: pending.id },
        data: {
          status: 'PENDING_APPROVAL',
          usedAt: new Date(),
          otpVerifiedAt: new Date(),
        },
      });
      await tx.emailChangeToken.updateMany({
        where: { userId: user.id, status: 'OTP_PENDING', id: { not: pending.id } },
        data: { status: 'CANCELLED', usedAt: new Date() },
      });
      return updated;
    });

    await this.audit.log({
      action: AUDIT_ACTIONS.emailChangeRequested,
      entityType: AUDIT_ENTITIES.emailChange,
      entityId: request.id,
      actorUserId: user.id,
      targetUserId: user.id,
      metadata: { currentEmail: request.currentEmail, newEmail: request.newEmail },
    });

    return {
      message: 'Request sent to super admin for email change approval.',
      status: 'PENDING_APPROVAL' as const,
      request: {
        id: request.id,
        currentEmail: request.currentEmail,
        newEmail: request.newEmail,
        status: request.status,
        createdAt: request.createdAt,
      },
    };
  }

  async getMyEmailChangeRequest(requestUser: { sub: string }) {
    const request = await this.prisma.emailChangeToken.findFirst({
      where: {
        userId: requestUser.sub,
        status: { in: ['OTP_PENDING', 'PENDING_APPROVAL'] },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        currentEmail: true,
        newEmail: true,
        status: true,
        createdAt: true,
        otpVerifiedAt: true,
        expiresAt: true,
      },
    });
    return { request };
  }

  private async assertCanChangeEmail(userId: string) {
    const globalRoles = await this.organizationAccess.getGlobalRoles(userId);
    if (globalRoles.some((role) => role.code === 'SUPER_ADMIN')) {
      throw new ForbiddenException('Super admins cannot change their email from this flow');
    }
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const email = dto.email.toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Always return the same message so callers cannot probe for registered emails.
    const message = 'If that email is registered, password reset instructions have been sent.';
    if (!user || !user.passwordHash || user.status !== 'ACTIVE') {
      return { message };
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = await bcrypt.hash(rawToken, 12);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash, expiresAt },
    });

    const frontendUrl = this.configService.get<string>('app.frontendUrl') ?? 'http://localhost:3000';
    const resetUrl = `${frontendUrl.replace(/\/$/, '')}/reset-password?token=${rawToken}`;
    // A delivery failure must not change the response, or callers could probe for accounts.
    await this.mail.trySend({
      to: user.email,
      subject: 'Reset your TIC Marketplace password',
      text: `Reset your password using this link (expires in 1 hour):\n\n${resetUrl}\n`,
      html: `<p>Reset your password using this link (expires in 1 hour):</p><p><a href="${resetUrl}">${resetUrl}</a></p>`,
    });

    return { message, ...(process.env.NODE_ENV !== 'production' ? { devResetUrl: resetUrl } : {}) };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const candidates = await this.prisma.passwordResetToken.findMany({
      where: { usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: true },
    });

    let matched: (typeof candidates)[number] | null = null;
    for (const candidate of candidates) {
      if (await bcrypt.compare(dto.token, candidate.tokenHash)) {
        matched = candidate;
        break;
      }
    }
    if (!matched) {
      throw new BadRequestException('This reset link is invalid or has expired');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: matched.userId }, data: { passwordHash } }),
      this.prisma.passwordResetToken.update({ where: { id: matched.id }, data: { usedAt: new Date() } }),
      this.prisma.refreshToken.updateMany({
        where: { userId: matched.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    return { message: 'Password updated. Sign in with your new password.' };
  }

  /**
   * Changes the signed-in user's password after checking the current one. Every other session
   * is revoked; the caller gets a fresh token pair so this device stays signed in.
   */
  async changePassword(requestUser: { sub: string }, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: requestUser.sub } });
    if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
      throw new UnauthorizedException('User not found');
    }

    const passwordValid = await bcrypt.compare(dto.currentPassword, user.passwordHash);
    if (!passwordValid) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (await bcrypt.compare(dto.newPassword, user.passwordHash)) {
      throw new BadRequestException('New password must be different from your current password');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
      this.prisma.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    const tokens = await this.createTokens(user.id, user.email);
    await this.storeRefreshToken(user.id, tokens.refreshToken);

    await this.mail.trySend({
      to: user.email,
      subject: 'Your TIC Marketplace password was changed',
      text: 'The password for your TIC Marketplace account was just changed. If this was not you, reset your password immediately and contact support.\n',
      html: '<p>The password for your TIC Marketplace account was just changed.</p><p>If this was not you, reset your password immediately and contact support.</p>',
    });

    return {
      message: 'Password updated. Other devices have been signed out.',
      user: this.publicUser(user),
      ...tokens,
    };
  }

  /** Records Terms & Conditions acceptance once; subsequent calls are no-ops. */
  async acceptTerms(requestUser: { sub: string }) {
    const user = await this.prisma.user.findUnique({ where: { id: requestUser.sub } });
    if (!user) throw new UnauthorizedException('User not found');
    if (user.status !== 'ACTIVE') throw new ForbiddenException('User account is not active');

    const updated =
      user.termsAcceptedAt != null
        ? user
        : await this.prisma.user.update({
            where: { id: user.id },
            data: { termsAcceptedAt: new Date() },
          });

    return { user: this.publicUser(updated) };
  }

  async getCurrentUser(requestUser: { sub: string }) {
    const user = await this.prisma.user.findUnique({
      where: { id: requestUser.sub },
      include: {
        organizationMemberships: {
          where: { membershipStatus: { in: ['ACTIVE', 'SUSPENDED'] } },
          orderBy: [{ lastAccessedAt: { sort: 'desc', nulls: 'last' } }, { joinedAt: 'asc' }],
          select: {
            membershipStatus: true,
            isOwner: true,
            organization: {
              select: { id: true, displayName: true, organizationType: true, status: true },
            },
            roles: {
              select: {
                role: { select: { id: true, code: true, name: true, organizationType: true, isActive: true } },
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const [globalRoles, globalPermissions] = await Promise.all([
      this.organizationAccess.getGlobalRoles(user.id),
      this.organizationAccess.getGlobalPermissions(user.id),
    ]);

    const organizations = user.organizationMemberships.map((membership) => ({
      id: membership.organization.id,
      displayName: membership.organization.displayName,
      organizationType: membership.organization.organizationType,
      status: membership.organization.status,
      membershipStatus: membership.membershipStatus,
      isOwner: membership.isOwner,
      roles: membership.roles
        .map(({ role }) => role)
        .filter((role) => isRoleCompatibleWithOrganization(role, membership.organization.organizationType))
        .map(({ id, code, name }) => ({ id, code, name })),
    }));

    // Memberships are ordered by last switch, so the first active one is the default context.
    const activeOrganizationId =
      organizations.find((organization) => organization.membershipStatus === 'ACTIVE')?.id ?? null;

    return {
      user: this.publicUser(user),
      globalRoles,
      /** @deprecated Phase 2 alias of globalRoles. */
      roles: globalRoles,
      /** Effective global (platform) permissions. Organization permissions come from /organizations/:id/permissions. */
      permissions: PermissionResolverService.toList(globalPermissions),
      organizations,
      activeOrganizationId,
    };
  }

  async validateUser(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        roles: {
          include: { role: true },
        },
      },
    });
  }

  async createTokens(userId: string, email: string) {
    const accessToken = this.jwtService.sign({ sub: userId, email });
    const refreshToken = this.jwtService.sign(
      { sub: userId, email, type: 'refresh' },
      {
        expiresIn: (this.configService.get('JWT_REFRESH_TTL') ?? '7d') as any,
      },
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: this.configService.get<number>('JWT_EXPIRES_IN') ?? 900,
    };
  }

  private async storeRefreshToken(userId: string, refreshToken: string) {
    await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: await this.hashRefreshToken(refreshToken),
        expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 7),
      },
    });
  }

  private async validateRefreshToken(refreshToken: string, requireActive = true) {
    const payload = this.jwtService.verify(refreshToken, {
      ignoreExpiration: false,
    });

    const userId = payload.sub as string;
    const validTokens = await this.prisma.refreshToken.findMany({
      where: { userId },
    });

    const token = await (async () => {
      for (const candidate of validTokens) {
        const isMatch = await bcrypt.compare(refreshToken, candidate.tokenHash);
        if (isMatch) {
          return candidate;
        }
      }
      return null;
    })();

    if (!token) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (requireActive && token.revokedAt) {
      throw new UnauthorizedException('Refresh token revoked');
    }

    if (token.expiresAt < new Date()) {
      throw new UnauthorizedException('Refresh token expired');
    }

    return token;
  }

  private async hashRefreshToken(token: string) {
    return bcrypt.hash(token, 10);
  }

  private publicUser(user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
    phone: string | null;
    emailVerifiedAt: Date | null;
    phoneVerifiedAt: Date | null;
    termsAcceptedAt: Date | null;
    lastLoginAt: Date | null;
  }): PublicUser {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      status: user.status,
      phone: user.phone,
      emailVerifiedAt: user.emailVerifiedAt,
      phoneVerifiedAt: user.phoneVerifiedAt,
      termsAcceptedAt: user.termsAcceptedAt,
      lastLoginAt: user.lastLoginAt,
    };
  }
}
