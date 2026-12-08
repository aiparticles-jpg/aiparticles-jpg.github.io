/**
 * Stable contact ordering shared by page and SharedWorker contexts.
 * Recent activity sorts first; equal or missing timestamps fall back to name.
 */
export function sortContactsByActivity(contacts) {
  if (!Array.isArray(contacts)) throw new TypeError("Contacts must be an array.");
  return [...contacts].sort((a, b) => {
    const aTime = Date.parse(a?.last_interaction_at || "") || 0;
    const bTime = Date.parse(b?.last_interaction_at || "") || 0;
    return bTime - aTime || String(a?.name || "").localeCompare(String(b?.name || ""));
  });
}
