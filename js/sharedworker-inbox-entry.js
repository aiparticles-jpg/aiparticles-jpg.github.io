import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=154";

self.onconnect = event => attachInboxPort(event.ports[0]);
