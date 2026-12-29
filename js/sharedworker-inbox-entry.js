import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=157";

self.onconnect = event => attachInboxPort(event.ports[0]);
