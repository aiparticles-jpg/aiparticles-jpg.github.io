import test from "node:test";
import assert from "node:assert/strict";
import { normalizePairwiseContactName, resolvePairwiseContactNameState, choosePairwiseContactDisplayName, hasPairwiseContactNameConflict } from "../js/pairwise-contact-name-domain.mjs";
const own={contact_surrogate:"own-surrogate",display_name:"Дамир",local_is_canonical_a:true,shared_secret:"secret",permission_ciphertext:"cipher",push_bootstrap_sent_at:"sent"};
const other={contact_surrogate:"other-surrogate",display_name:"Алина",local_is_canonical_a:false};
const derive=async(id,role)=>id==="own-invite"&&role?"own-surrogate":"new-surrogate";
test("existing identity + same name updates the existing contact and preserves its spelling",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"own-invite"},contacts:[own,other],name:" дамир ",deriveSurrogate:derive});
 assert.equal(s.existingContact,own);assert.equal(s.nameConflict,false);
 assert.equal(choosePairwiseContactDisplayName({requestedName:" дамир ",existingContact:own}),"Дамир");
});
test("existing identity + changed name supports rename and keep-current-name",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"own-invite"},contacts:[own,other],name:"Новое имя",deriveSurrogate:derive});
 assert.equal(s.existingContact,own);assert.equal(s.nameConflict,false);
 assert.equal(choosePairwiseContactDisplayName({requestedName:"Новое имя",existingContact:own}),"Новое имя");
 assert.equal(choosePairwiseContactDisplayName({requestedName:"Новое имя",existingContact:own,keepExistingName:true}),"Дамир");
});
test("new identity + free name is allowed",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"new-invite"},contacts:[own,other],name:"Новый контакт",deriveSurrogate:derive});
 assert.equal(s.existingContact,null);assert.equal(s.nameConflict,false);
 assert.equal(hasPairwiseContactNameConflict([own,other],"Новый контакт"),false);
});
test("new identity + occupied name is blocked with trim/case/NFC normalization",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"new-invite"},contacts:[own,other],name:" АЛИНА ",deriveSurrogate:derive});
 assert.equal(s.nameConflict,true);assert.equal(hasPairwiseContactNameConflict([own,other],"Алина"),true);
 assert.equal(hasPairwiseContactNameConflict([own,other],"Свободное"),false);
 assert.equal(normalizePairwiseContactName("е\u0308"),normalizePairwiseContactName("ё"));
});
test("stable identity takes precedence over a name used by another record",async()=>{
 const same={...own,display_name:"Алина"};
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"own-invite"},contacts:[same,other],name:"Алина",deriveSurrogate:derive});
 assert.equal(s.existingContact,same);assert.equal(s.nameConflict,false);
});
test("final pre-save recheck detects a collision introduced after initial validation",()=>{
 const contacts=[own];assert.equal(hasPairwiseContactNameConflict(contacts,"Алина"),false);
 contacts.push(other);assert.equal(hasPairwiseContactNameConflict(contacts,"Алина"),true);
});
