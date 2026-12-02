import { Inject, Injectable, Logger } from "@nestjs/common";

import { NOTIFICATION_TYPE, NotificationsService } from "../notifications/notifications.service.ts";
import { pgQuery } from "../wallet/wallet.atomic.ts";

export interface ClientInfo {
  ip: string;
  userAgent: string;
}

@Injectable()
export class SignInsService {
  private readonly logger = new Logger(SignInsService.name);

  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  /** Writes one attempt. Never throws: history must not break signing in. A success from an IP this user never used before sends a notice. */
  async record(input: { userId?: number; email?: string; client: ClientInfo; success: boolean; reason?: string }): Promise<void> {
    try {
      const { userId, email, client, success, reason } = input;
      let isNewIp = false;
      if (success && userId) {
        const [seen] = await pgQuery<{ any: boolean; same: boolean }>(
          `SELECT count(*) > 0 AS any, coalesce(bool_or(ip = $2), false) AS same
             FROM "LoginEvent" WHERE "userId" = $1 AND success`,
          [userId, client.ip],
        );
        isNewIp = !!seen?.any && !seen.same;
      }
      await pgQuery(
        `INSERT INTO "LoginEvent"("userId", email, ip, "userAgent", success, reason)
         VALUES (coalesce($1, (SELECT id FROM "User" WHERE email = $2)), $2, $3, $4, $5, $6)`,
        [userId ?? null, email ?? null, client.ip, client.userAgent.slice(0, 200), success, reason ?? null],
      );
      if (isNewIp) {
        await this.notifications.notify(
          userId!,
          NOTIFICATION_TYPE.SECURITY,
          "New sign-in",
          `Your account was signed in from a new location (${client.ip}). If this wasn't you, sign out of all devices and change your password.`,
        );
      }
    } catch (err) {
      this.logger.warn(`sign-in history write failed: ${String(err)}`);
    }
  }

  /** Newest first. Failed attempts on the account are included so the owner can spot guessing. */
  recent(userId: number, limit = 20) {
    return pgQuery<{ id: number; ip: string | null; userAgent: string | null; success: boolean; reason: string | null; createdAt: Date }>(
      `SELECT id, ip, "userAgent", success, reason, "createdAt" FROM "LoginEvent"
        WHERE "userId" = $1 ORDER BY id DESC LIMIT $2`,
      [userId, limit],
    );
  }

  /** For admins: recent failures, and IPs with 5 or more failures in the window. */
  async suspicious(hours = 24) {
    const failures = await pgQuery<{ id: number; email: string | null; ip: string | null; reason: string | null; createdAt: Date }>(
      `SELECT id, email, ip, reason, "createdAt" FROM "LoginEvent"
        WHERE NOT success AND "createdAt" > now() - make_interval(hours => $1) ORDER BY id DESC LIMIT 200`,
      [hours],
    );
    const noisyIps = await pgQuery<{ ip: string; failures: string; accounts: string }>(
      `SELECT ip, count(*) AS failures, count(DISTINCT coalesce(email, "userId"::text)) AS accounts FROM "LoginEvent"
        WHERE NOT success AND "createdAt" > now() - make_interval(hours => $1) AND ip IS NOT NULL
        GROUP BY ip HAVING count(*) >= 5 ORDER BY count(*) DESC LIMIT 50`,
      [hours],
    );
    return { failures, noisyIps };
  }
}
