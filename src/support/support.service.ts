import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { IsString, MaxLength, MinLength } from "class-validator";

import { NOTIFICATION_TYPE, NotificationsService } from "../notifications/notifications.service.ts";
import { PrismaService } from "../prisma/prisma.service.ts";

export const TICKET_STATUS = { OPEN: "open", ANSWERED: "answered", CLOSED: "closed" } as const;

export class CreateTicketDto {
  @IsString() @MinLength(3) @MaxLength(120)
  subject!: string;

  @IsString() @MinLength(1) @MaxLength(4000)
  body!: string;
}

export class MessageDto {
  @IsString() @MinLength(1) @MaxLength(4000)
  body!: string;
}

/** shortcut: static FAQ in code; move to a table + admin editor when content changes often. */
export const FAQ = [
  { q: "How do I deposit?", a: "Open Deposit, enter an amount in USD and pay the invoice on the OxaPay page. Your wallet is credited once the payment is confirmed." },
  { q: "How long do withdrawals take?", a: "Withdrawals are sent to the address you provide after review. KYC may be required first." },
  { q: "Why is my deposit not showing?", a: "Confirmations can take a few minutes. Open Deposit and press refresh on the payment; if it is still missing after an hour, open a support ticket with the payment ID." },
  { q: "How do I verify my identity (KYC)?", a: "Submit your details and documents from your profile. We review submissions and notify you of the result." },
  { q: "How do I set limits or take a break?", a: "Use the responsible-gambling settings to set daily deposit and loss limits, a cooling-off period or self-exclusion." },
];

// Explicit checks too: the dev runner (tsx) has no decorator metadata, so the global ValidationPipe is a no-op there.
function need(value: unknown, field: string, min: number, max: number): string {
  const v = typeof value === "string" ? value.trim() : "";
  if (v.length < min || v.length > max) throw new BadRequestException(`${field} must be ${min}-${max} characters`);
  return v;
}

@Injectable()
export class SupportService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  private get tickets() {
    return this.prisma.client.orm.public.SupportTicket;
  }
  private get messages() {
    return this.prisma.client.orm.public.SupportMessage;
  }

  async create(userId: number, dto: CreateTicketDto) {
    const subject = need(dto.subject, "subject", 3, 120);
    const body = need(dto.body, "body", 1, 4000);
    const ticket = await this.tickets.create({ userId, subject, status: TICKET_STATUS.OPEN });
    await this.messages.create({ ticketId: ticket.id, authorId: userId, isStaff: false, body });
    return ticket;
  }

  listMine(userId: number) {
    return this.tickets
      .where({ userId })
      .orderBy((t) => t.id.desc())
      .all();
  }

  /** Admin: all tickets, optional status filter. */
  listAll(status?: string) {
    const q = status ? this.tickets.where({ status }) : this.tickets;
    return q.orderBy((t) => t.id.desc()).limit(200).all();
  }

  /** Owner sees own ticket; staff sees any. */
  async get(ticketId: number, userId: number, staff: boolean) {
    const ticket = await this.tickets.where({ id: ticketId }).first();
    if (!ticket || (!staff && ticket.userId !== userId)) throw new NotFoundException("Ticket not found");
    const messages = await this.messages
      .where({ ticketId })
      .orderBy((m) => m.id.asc())
      .all();
    return { ...ticket, messages };
  }

  async reply(ticketId: number, authorId: number, staff: boolean, dto: MessageDto) {
    const body = need(dto.body, "body", 1, 4000);
    const { userId, status } = await this.get(ticketId, authorId, staff);
    if (status === TICKET_STATUS.CLOSED) throw new BadRequestException("Ticket is closed");
    await this.messages.create({ ticketId, authorId, isStaff: staff, body });
    await this.tickets.where({ id: ticketId }).update({ status: staff ? TICKET_STATUS.ANSWERED : TICKET_STATUS.OPEN });
    if (staff) {
      await this.notifications.notify(userId, NOTIFICATION_TYPE.SUPPORT, "Support replied", `New reply on your ticket "${(await this.tickets.where({ id: ticketId }).first())?.subject ?? ""}".`);
    }
    return this.get(ticketId, authorId, staff);
  }

  async close(ticketId: number, userId: number, staff: boolean) {
    await this.get(ticketId, userId, staff);
    await this.tickets.where({ id: ticketId }).update({ status: TICKET_STATUS.CLOSED });
    return { ok: true };
  }
}
