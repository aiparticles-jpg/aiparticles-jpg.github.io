import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=148";

self.onconnect = event => attachInboxPort(event.ports[0]);
