import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=152";

self.onconnect = event => attachInboxPort(event.ports[0]);
