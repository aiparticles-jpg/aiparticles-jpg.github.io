import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=156";

self.onconnect = event => attachInboxPort(event.ports[0]);
