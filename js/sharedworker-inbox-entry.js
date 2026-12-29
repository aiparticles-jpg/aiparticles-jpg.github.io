import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=153";

self.onconnect = event => attachInboxPort(event.ports[0]);
