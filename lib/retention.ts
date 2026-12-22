import "server-only";
// Keeps personal data no longer than the Privacy Notice says (DPDP Act: delete data once it is no longer needed). Run by the
// scheduled call to /api/debug/run, next to the rate-limit clean-up.
//   - activity log and sign-in log: ACTIVITY_RETENTION_DAYS (default 180)
//   - error reports: one year after they were last seen
import { db } from "@/lib/db";
import { activityRetentionDays } from "@/lib/consent";

export async function prunePersonalData(now = new Date(), env: Record<string, string | undefined> = process.env) {
  const days = activityRetentionDays(env);
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const yearAgo = new Date(now.getTime() - 365 * 86_400_000);
  const [activity, logins, errors] = await Promise.all([
    db.userActivity.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.loginEvent.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.errorLog.deleteMany({ where: { lastSeenAt: { lt: yearAgo } } }),
  ]);
  return { days, activity: activity.count, logins: logins.count, errors: errors.count };
}
