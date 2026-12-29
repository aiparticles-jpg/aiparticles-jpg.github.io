import assert from "node:assert/strict";\nimport { readFile } from "node:fs/promises";
import { runPairwiseContactImportStep } from "../js/pairwise-contact-import-diagnostics.mjs";
const events=[],log=message=>events.push(message);
const redeemed=await runPairwiseContactImportStep("redeem_new_invitation",async()=>({pair_created:true,contact_surrogate:"0123456789abcdef",current_outgoing_secret:"A".repeat(43)}),log);
assert.equal(redeemed.pair_created,true);
await assert.rejects(runPairwiseContactImportStep("save_local_contact",async()=>{throw new DOMException("The quota has been exceeded.","QuotaExceededError");},log),error=>{
 assert.equal(error.name,"QuotaExceededError");assert.equal(error.contactImportPhase,"save_local_contact");return true;
});
assert.ok(events.includes("[contact import] phase=redeem_new_invitation completed."));
assert.ok(events.some(line=>line.includes("phase=save_local_contact failed")&&line.includes("error_name=QuotaExceededError")&&line.includes("error_message=The quota has been exceeded.")));
assert.ok(!events.some(line=>line.includes("A".repeat(43))));
const retryEvents=[];
await assert.rejects(runPairwiseContactImportStep("enqueue_pairwise_contact_linked",async()=>{const error=new Error("HTTP request failed");error.code="WORKER_UNAVAILABLE";error.context={status:503};throw error;},message=>retryEvents.push(message)));
assert.ok(retryEvents.some(line=>line.includes("phase=enqueue_pairwise_contact_linked failed")&&line.includes("error_code=WORKER_UNAVAILABLE")&&line.includes("http_status=503")));

// Reproduce the reported failure: the redemption endpoint succeeds, but the
// returned existing-pair state has no local E2EE secret and validation aborts.
const reproductionEvents=[];
const redemptionResult=await runPairwiseContactImportStep("redeem_new_invitation",async()=>({
 pair_created:false,contact_surrogate:"0123456789abcdef",local_is_canonical_a:true
}),message=>reproductionEvents.push(message));
assert.equal(redemptionResult.pair_created,false);
await assert.rejects(runPairwiseContactImportStep("validate_redeemed_contact",()=>{
 if(typeof redemptionResult.current_outgoing_secret!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(redemptionResult.current_outgoing_secret)){
  throw new Error("existing_pairwise_contact_not_found_locally");
 }
 return true;
},message=>reproductionEvents.push(message)),error=>{
 assert.equal(error.message,"existing_pairwise_contact_not_found_locally");
 assert.equal(error.contactImportPhase,"validate_redeemed_contact");
 return true;
});
const failure=reproductionEvents.find(line=>line.includes("phase=validate_redeemed_contact failed"));
assert.ok(failure,"the exact failing phase must be recorded");
assert.ok(failure.includes("error_message=existing_pairwise_contact_not_found_locally"));
assert.ok(failure.includes("stack="),"diagnostics must include the exception stack");
assert.ok(reproductionEvents.includes("[contact import] phase=redeem_new_invitation completed."));
assert.ok(!reproductionEvents.some(line=>line.includes("0123456789abcdef")||line.includes("current_outgoing_secret")));

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
assert.match(app,/runPairwiseContactImportStep\\("validate_redeemed_contact"/);
assert.match(app,/pairwise-contact-import-diagnostics\\.mjs\\?v=2/);
console.log("PASS: contact-import diagnostics include stack and reproduce successful redemption followed by missing-local-secret validation failure.");
