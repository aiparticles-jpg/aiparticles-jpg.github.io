import { createSupabaseConversationRepository } from "./supabase-conversation-repository.mjs?v=1";
import {
  addConversationEvent,
  listConversationEvents,
  updateConversationMessageDeliveryStatus
} from "./local-store.js?v=36";

const repository = createSupabaseConversationRepository({
  addEvent: addConversationEvent,
  listEvents: listConversationEvents,
  updateDeliveryStatus: updateConversationMessageDeliveryStatus
});

function reply(port, id, ok, result, error) {
  try {
    port.postMessage({
      type: "CONVERSATION_REPOSITORY_RESULT",
      id,
      ok,
      ...(ok ? { result } : { error: String(error?.message || error || "Conversation repository request failed.") })
    });
  } catch {}
}

onconnect = event => {
  const port = event.ports[0];
  port.onmessage = async messageEvent => {
    const request = messageEvent.data || {};
    const { id, method, args = {} } = request;
    if (typeof id !== "string" || !id) return;

    try {
      let result;
      switch (method) {
        case "persistEvent":
          result = await repository.persistEvent(args.event);
          break;
        case "markSent":
          result = await repository.markSent(args.event);
          break;
        case "markDelivered":
          result = await repository.markDelivered(args.event);
          break;
        case "listEvents":
          result = await listConversationEvents(args.contactUserId);
          break;
        default:
          throw new TypeError("Unsupported conversation repository method.");
      }
      reply(port, id, true, result);
    } catch (error) {
      reply(port, id, false, null, error);
    }
  };
  port.start();
};
