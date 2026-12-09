import mail from "nodemailer";
import sql, { type Transaction } from "mssql";
import { env } from "../config/env";
import type { OutboxEvent } from "../modules/outbox/queries";

const transport = mail.createTransport({
  host: env.SMTP_HOST, port: env.SMTP_PORT, secure: false,
  connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10_000,
  disableFileAccess: true, disableUrlAccess: true,
});

export async function deliverEmail(transaction: Transaction, event: OutboxEvent, replay: boolean) {
  if (event.forceFailure && !replay) throw new Error("Injected SMTP failure");
  let recipient = "lab-inbox@example.test";
  if (event.expenseId) {
    const { recordset } = await transaction.request().input("id", sql.UniqueIdentifier, event.expenseId)
      .query<{ email: string }>(`SELECT u.email FROM dbo.expenses e JOIN dbo.users u ON u.id = e.employee_id WHERE e.id = @id;`);
    if (!recordset[0]) throw new Error("Missing employee");
    recipient = recordset[0].email;
  }
  // SMTP acceptance and a SQL commit cannot share an atomic transaction; the stable ID helps investigation.
  await transport.sendMail({
    from: "expenses@example.test", to: recipient, messageId: "<" + event.id + "@expense-lab.example.test>",
    subject: event.expenseId ? "Expense approved" : "Learning Lab sample email",
    text: event.expenseId ? "Your reimbursement request was approved. Check the expense dashboard for payment status."
      : "The learning lab worker delivered this event.",
  });
}
