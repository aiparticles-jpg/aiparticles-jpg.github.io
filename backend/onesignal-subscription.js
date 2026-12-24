const WEB_PUSH_TYPES = new Set(["Web Push", "ChromePush", "FirefoxPush", "SafariPush", "SafariLegacyPush"]);
const UUID_RE = /^[0-9a-f-]{36}$/i;

function isActiveWebPushSubscription(item) {
  return !!item &&
    WEB_PUSH_TYPES.has(item.type) &&
    item.enabled !== false &&
    Number(item.notification_types) > 0 &&
    UUID_RE.test(item.id || "");
}

module.exports = { isActiveWebPushSubscription };
