import assert from "node:assert/strict";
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
console.log("PASS: contact-import diagnostics preserve failing phase and exception details without invitation secrets.");
