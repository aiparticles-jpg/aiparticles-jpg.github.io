import { attachInboxPort } from "./sharedworker-inbox-runtime.js?v=158";

self.onconnect = event => attachInboxPort(event.ports[0]);
