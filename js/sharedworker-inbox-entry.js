import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=150";

self.onconnect = event => attachInboxPort(event.ports[0]);
