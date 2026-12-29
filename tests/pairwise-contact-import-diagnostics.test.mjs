import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runPairwiseContactImportStep } from "../js/pairwise-contact-import-diagnostics.mjs";

const events=[];
const log=message=>events.push(message);

// Reproduce the failing server-success/local-state-missing path. Redemption
// returns an existing server pair, but this browser has no local directional key.
const redemption=await runPairwiseContactImportStep("redeem_new_invitation",async()=>({
 pair_created:false,
 contact_surrogate:"0123456789abcdef",
 local_is_canonical_a:true
}),log);
assert.equal(redemption.pair_created,false);
await assert.rejects(runPairwiseContactImportStep("validate_redeemed_contact",()=>{
 if(typeof redemption.current_outgoing_secret!=="string"||
    !/^[A-Za-z0-9_-]{43}$/.test(redemption.current_outgoing_secret)){
  throw new Error("existing_pairwise_contact_not_found_locally");
 }
 return true;
},log),error=>{
 assert.equal(error.message,"existing_pairwise_contact_not_found_locally");
 assert.equal(error.contactImportPhase,"validate_redeemed_contact");
 return true;
});
const failure=events.find(line=>line.includes("phase=validate_redeemed_contact failed"));
assert.ok(failure);
assert.ok(failure.includes("error_message=existing_pairwise_contact_not_found_locally"));
assert.ok(failure.includes("stack="));
assert.ok(events.includes("[contact import] phase=redeem_new_invitation completed."));
assert.ok(!events.some(line=>line.includes("0123456789abcdef")||line.includes("current_outgoing_secret")));

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
assert.match(app,/runPairwiseContactImportStep\("validate_redeemed_contact"/);
assert.match(app,/pairwise-contact-import-diagnostics\.mjs\?v=2/);
console.log("PASS: successful redemption followed by missing-local-secret validation records the exact phase, error and stack.");
