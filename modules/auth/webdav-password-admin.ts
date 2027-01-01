import { all, run } from "@/modules/platform/db";

export async function webdavPasswordOwners(now = Date.now()) {
  return (
    await all<{ id: string; name: string; email: string; n: number; used: number | null }>(
      `SELECT u.id,u.name,u.email,COUNT(*) n,MAX(w.last_used_at) used FROM webdav_passwords w JOIN users u ON u.id=w.user_id
       WHERE w.expires_at IS NULL OR w.expires_at>? GROUP BY u.id,u.name,u.email ORDER BY COALESCE(MAX(w.last_used_at),0) DESC,u.name,u.id LIMIT 200`,
      now,
    )
  ).map((r) => ({ userId: r.id, owner: r.name, email: r.email, count: Number(r.n), lastUsedAt: r.used === null ? null : Number(r.used) }));
}
// All of a person's, expired ones too: at once, with their locks.
export const revokeWebdavPasswordsOf = async (userId: string) => (await run("DELETE FROM webdav_passwords WHERE user_id=?", userId)).changes;
