import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");

test("active app issues and refreshes directional pairwise push permissions",()=>{
 assert.match(app,/issuePairwisePushPermissions,\\s*loadMyPairwisePushPermissions/);
 assert.match(app,/async function issuePairwisePushPermissionsForContact\(contact\)/);
 assert.match(app,/await issuePairwisePushPermissions\(getSupabaseClient\(\),contact\.contact_surrogate\)/);
 assert.match(app,/async function refreshPairwisePushPermissions\(\)/);
 assert.match(app,/void refreshPairwisePushPermissions\(\)/);
 assert.match(app,/await issuePairwisePushPermissionsForContact\(contact\)/);
});

test("pairwise message and outgoing call paths send v2 pushes after durable signaling succeeds",()=>{
 assert.match(app,/sendPairwisePush\(pairwiseContact,"new_message",crypto\.randomUUID\(\)/);
 assert.match(app,/if\(messageType==="call_offer"\)/);
 assert.match(app,/sendPairwisePush\(contact,"incoming_call"/);
 assert.match(app,/publishPairwiseTypedMessageInWorker\(contact,messageType,body\)/);
});
