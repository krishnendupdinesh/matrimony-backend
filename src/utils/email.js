import nodemailer from "nodemailer";
import { env } from "../config/env.js";

// Returns true when SMTP host, user, and password are configured.
export function isSmtpConfigured() {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

// Sends a password reset email via SMTP, or logs the reset link in development if SMTP is not set.
export async function sendPasswordResetEmail(toEmail, resetLink) {
  if (!isSmtpConfigured()) {
    if (!env.isProduction) {
      console.log(`[DEV PASSWORD RESET] To: ${toEmail} | Link: ${resetLink}`);
      return;
    }
    throw new Error("SMTP is not configured in production.");
  }

  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  });

  await transporter.sendMail({
    from: env.SMTP_FROM,
    to: toEmail,
    subject: "Reset your Manasammatham password",
    text: `You requested a password reset for your Manasammatham account.\n\nOpen this link within 30 minutes to choose a new password:\n${resetLink}\n\nIf you did not request this, you can safely ignore this email.`,
    html: `<p>You requested a password reset for your <strong>Manasammatham</strong> account.</p><p><a href="${resetLink}">Click here to reset your password</a> (valid for 30 minutes).</p><p>If you did not request this, you can safely ignore this email.</p>`,
  });
}
