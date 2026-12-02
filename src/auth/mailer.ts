import nodemailer from "nodemailer";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
}

function transportFor(cfg: SmtpConfig) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 465,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
  });
}

export async function verifySmtp(cfg: SmtpConfig) {
  await transportFor(cfg).verify();
}

export async function sendMail(cfg: SmtpConfig, to: string, subject: string, text: string) {
  await transportFor(cfg).sendMail({ from: cfg.from, to, subject, text });
}
