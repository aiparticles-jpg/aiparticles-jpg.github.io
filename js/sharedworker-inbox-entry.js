import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=160";

self.onconnect = event => attachInboxPort(event.ports[0]);
