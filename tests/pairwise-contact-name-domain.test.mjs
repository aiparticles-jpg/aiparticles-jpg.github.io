import test from "node:test";
import assert from "node:assert/strict";
import { normalizePairwiseContactName, resolvePairwiseContactNameState, choosePairwiseContactDisplayName, hasPairwiseContactNameConflict } from "../js/pairwise-contact-name-domain.mjs";
const own={contact_surrogate:"0123456789abcdef",invitation_key_hash:"a".repeat(64),display_name:"Дамир",local_is_canonical_a:true,shared_secret:"secret",permission_ciphertext:"cipher",push_bootstrap_sent_at:"sent"};
const other={contact_surrogate:"fedcba9876543210",invitation_key_hash:"b".repeat(64),display_name:"Алина",local_is_canonical_a:false};
const hash=async id=>id==="own-invite"?"a".repeat(64):"c".repeat(64);
test("existing identity + same name updates the existing contact and preserves spelling",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"own-invite"},contacts:[own,other],name:" дамир ",deriveInvitationKeyHash:hash});
 assert.equal(s.existingContact,own);assert.equal(s.nameConflict,false);
 assert.equal(choosePairwiseContactDisplayName({requestedName:" дамир ",existingContact:own}),"Дамир");
});
test("existing identity + changed name supports rename and keep-current-name",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"own-invite"},contacts:[own,other],name:"Новое имя",deriveInvitationKeyHash:hash});
 assert.equal(s.existingContact,own);assert.equal(s.nameConflict,false);
 assert.equal(choosePairwiseContactDisplayName({requestedName:"Новое имя",existingContact:own}),"Новое имя");
 assert.equal(choosePairwiseContactDisplayName({requestedName:"Новое имя",existingContact:own,keepExistingName:true}),"Дамир");
});
test("new identity + free name is allowed",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"new-invite"},contacts:[own,other],name:"Новый контакт",deriveInvitationKeyHash:hash});
 assert.equal(s.existingContact,null);assert.equal(s.nameConflict,false);
 assert.equal(hasPairwiseContactNameConflict([own,other],"Новый контакт"),false);
});
test("new identity + occupied name is blocked with trim/case/NFC normalization",async()=>{
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"new-invite"},contacts:[own,other],name:" АЛИНА ",deriveInvitationKeyHash:hash});
 assert.equal(s.nameConflict,true);assert.equal(hasPairwiseContactNameConflict([own,other],"Алина"),true);
 assert.equal(hasPairwiseContactNameConflict([own,other],"Свободное"),false);
 assert.equal(normalizePairwiseContactName("е\u0308"),normalizePairwiseContactName("ё"));
});
test("stable identity takes precedence over a name used by another record",async()=>{
 const same={...own,display_name:"Алина"};
 const s=await resolvePairwiseContactNameState({invitation:{invitation_id:"own-invite"},contacts:[same,other],name:"Алина",deriveInvitationKeyHash:hash});
 assert.equal(s.existingContact,same);assert.equal(s.nameConflict,false);
});
test("final pre-save recheck detects a collision introduced after initial validation",()=>{
 const contacts=[own];assert.equal(hasPairwiseContactNameConflict(contacts,"Алина"),false);
 contacts.push(other);assert.equal(hasPairwiseContactNameConflict(contacts,"Алина"),true);
});
