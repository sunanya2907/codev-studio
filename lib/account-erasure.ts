import "server-only";
// Deleting an account on the person's request (DPDP Act section 12: the right to erasure; the Privacy Notice promises it within
// 30 days). Removes everything personal about them in one transaction:
//   - deleted: account, sign-ins and sessions, projects, builds and their versions, build jobs and their events, deployments,
//     voice sessions, tester redemptions, access requests, activity and sign-in logs, consent records, trial keys, verification codes
//   - kept without the person: AI cost records and error reports (the user id is removed)
//   - kept: payment references (RazorpayPayment), because tax law requires payment records; they hold no name or email
// Screenshots of their generated sites in the bucket are deleted by the bucket's 90-day rule.
import { db } from "@/lib/db";

export type ErasureResult = { buildJobs: number; buildVersions: number; deployments: number; activity: number; logins: number; requests: number };

export async function eraseAccount(userId: string, email: string): Promise<ErasureResult> {
  return db.$transaction(async (tx) => {
    const jobs = await tx.buildJob.findMany({ where: { userId }, select: { id: true } });
    const jobIds = jobs.map((j) => j.id);
    if (jobIds.length) await tx.buildEvent.deleteMany({ where: { jobId: { in: jobIds } } });
    const buildJobs = (await tx.buildJob.deleteMany({ where: { userId } })).count;
    const buildVersions = (await tx.buildVersion.deleteMany({ where: { userId } })).count;
    const deployments = (await tx.siteDeployment.deleteMany({ where: { userId } })).count;
    await tx.gatewayToken.deleteMany({ where: { userId } });
    const requests = (await tx.accessRequest.deleteMany({ where: { userId } })).count;
    const activity = (await tx.userActivity.deleteMany({ where: { userId } })).count;
    const logins = (await tx.loginEvent.deleteMany({ where: { OR: [{ userId }, { email }, { email: email.toLowerCase() }] } })).count;
    await tx.emailVerification.deleteMany({ where: { userId } });
    await tx.aiCallLog.updateMany({ where: { userId }, data: { userId: null } });
    await tx.errorLog.updateMany({ where: { userId }, data: { userId: null } });
    // the rest goes with the user (onDelete: Cascade): accounts, sessions, projects, history, voice, tester redemptions, consents
    await tx.user.delete({ where: { id: userId } });
    return { buildJobs, buildVersions, deployments, activity, logins, requests };
  });
}
