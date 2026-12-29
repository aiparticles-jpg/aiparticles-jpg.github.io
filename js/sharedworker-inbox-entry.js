import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=151";

self.onconnect = event => attachInboxPort(event.ports[0]);
