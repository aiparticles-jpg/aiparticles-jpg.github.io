/**
 * Worker-compatible boundary for durable local conversation effects.
 * Storage functions are injected so this module has no page, DOM, Auth or transport dependency.
 */
export function createSupabaseConversationRepository({ addEvent, listEvents, updateDeliveryStatus } = {}) {
  if (typeof addEvent !== "function" ||
      typeof listEvents !== "function" ||
      typeof updateDeliveryStatus !== "function") {
    throw new TypeError("Conversation storage functions are required.");
  }

  return Object.freeze({
    async persistEvent(event) {
      if (!event || typeof event !== "object" ||
          typeof event.id !== "string" || !event.id ||
          typeof event.contact_user_id !== "string" || !event.contact_user_id) {
        throw new TypeError("A conversation event with an ID and contact is required.");
      }
      await addEvent(event);
      const storedEvents = await listEvents(event.contact_user_id);
      const storedEvent = storedEvents.find(item => item.id === event.id);
      if (!storedEvent ||
          storedEvent.type !== event.type ||
          storedEvent.direction !== event.direction ||
          (event.type === "text" && storedEvent.text !== event.text)) {
        throw new Error("Local conversation read-after-write verification failed for " + event.id.slice(0, 12) + ".");
      }
      return storedEvent;
    },

    async markDelivered(event) {
      if (!event || typeof event !== "object") throw new TypeError("A delivery event is required.");
      return updateDeliveryStatus(event.contact_user_id, event.message_id, "delivered", event.delivered_at);
    },

    async markSent(event) {
      if (!event || typeof event !== "object") throw new TypeError("A sent event is required.");
      return updateDeliveryStatus(event.contact_user_id, event.message_id, "sent");
    }
  });
}
