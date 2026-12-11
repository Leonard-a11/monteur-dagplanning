// E-mail versturen (voor de dagelijkse afdruk). Gebruikt SMTP als SMTP_HOST is
// ingesteld, en anders het lokale sendmail van de server (bv. op Plesk).
import nodemailer from 'nodemailer';
import fs from 'node:fs';

const SENDMAIL = ['/usr/sbin/sendmail', '/usr/lib/sendmail'].find((p) => fs.existsSync(p));

function transport() {
  if (process.env.SMTP_HOST) {
    const port = Number(process.env.SMTP_PORT) || 587;
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: process.env.SMTP_GEBRUIKER ? { user: process.env.SMTP_GEBRUIKER, pass: process.env.SMTP_WACHTWOORD } : undefined,
    });
  }
  if (SENDMAIL) return nodemailer.createTransport({ sendmail: true, path: SENDMAIL, newline: 'unix' });
  return null;
}

export const mailIngesteld = () => !!(process.env.AFDRUK_EMAIL && (process.env.SMTP_HOST || SENDMAIL));

export async function stuurMail({ aan, onderwerp, tekst, bijlagen = [] }) {
  const t = transport();
  if (!t) throw new Error('Geen e-mail ingesteld (SMTP_HOST of sendmail ontbreekt).');
  const van = process.env.MAIL_VAN || process.env.SMTP_GEBRUIKER || 'planning@localhost';
  return t.sendMail({ from: van, to: aan, subject: onderwerp, text: tekst, attachments: bijlagen });
}
