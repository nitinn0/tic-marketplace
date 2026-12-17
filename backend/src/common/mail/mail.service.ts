import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export interface MailTransport {
  readonly name: string;
  /** True when messages actually leave the server (not just logged). */
  readonly delivers: boolean;
  send(message: MailMessage): Promise<void>;
}

/**
 * Development transport: writes messages to the application log and keeps a small in-memory
 * outbox so local runs and tests can read invitation links without an external provider.
 */
class LogMailTransport implements MailTransport {
  readonly name = 'log';
  readonly delivers = false;
  private readonly logger = new Logger('MailLogTransport');

  constructor(private readonly outbox: MailMessage[]) {}

  async send(message: MailMessage) {
    this.outbox.push(message);
    if (this.outbox.length > 50) {
      this.outbox.shift();
    }
    this.logger.log(`To: ${message.to} | Subject: ${message.subject}\n${message.text}`);
  }
}

/** Sends through the Resend HTTP API (https://resend.com). Needs RESEND_API_KEY and MAIL_FROM. */
class ResendMailTransport implements MailTransport {
  readonly name = 'resend';
  readonly delivers = true;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: MailMessage) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Resend rejected the message (${response.status}): ${body.slice(0, 300)}`);
    }
  }
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly outbox: MailMessage[] = [];
  private readonly transport: MailTransport;

  constructor(private readonly configService: ConfigService) {
    const resendKey = (this.configService.get<string>('RESEND_API_KEY') ?? '').trim();
    const transportName = (
      this.configService.get<string>('MAIL_TRANSPORT') ?? (resendKey ? 'resend' : 'log')
    ).trim();
    switch (transportName) {
      case 'log':
        this.transport = new LogMailTransport(this.outbox);
        if (this.configService.get<string>('NODE_ENV') === 'production') {
          this.logger.warn(
            'MAIL_TRANSPORT is "log": emails (password resets, invitations, codes) are only written to the server log. Set RESEND_API_KEY and MAIL_FROM to deliver them.',
          );
        }
        break;
      case 'resend': {
        const from = (this.configService.get<string>('MAIL_FROM') ?? '').trim();
        if (!resendKey || !from) {
          throw new Error('MAIL_TRANSPORT "resend" needs RESEND_API_KEY and MAIL_FROM');
        }
        this.transport = new ResendMailTransport(resendKey, from);
        break;
      }
      default:
        throw new Error(`Unsupported MAIL_TRANSPORT "${transportName}"`);
    }
  }

  /** True when a real provider is configured, so recipients actually receive messages. */
  get delivers() {
    return this.transport.delivers;
  }

  async send(message: MailMessage) {
    await this.transport.send(message);
  }

  /** Like send, but logs a failure instead of throwing, for flows that must not reveal delivery errors. */
  async trySend(message: MailMessage) {
    try {
      await this.transport.send(message);
      return true;
    } catch (error) {
      this.logger.error(
        `Failed to send "${message.subject}" to ${message.to}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  getOutbox(): readonly MailMessage[] {
    return this.outbox;
  }
}
