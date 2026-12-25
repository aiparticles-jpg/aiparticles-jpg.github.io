import test from "node:test";
import assert from "node:assert/strict";
import { normalizePairwiseContactName, resolvePairwiseContactNameState, choosePairwiseContactDisplayName, hasPairwiseContactNameConflict } from "../js/pairwise-contact-name-domain.mjs";
const own={contact_surrogate:"0123456789abcdef",display_name:"Дамир",local_is_canonical_a:true,current_outgoing_secret:"A".repeat(43),peer_proposed_keys:["B".repeat(43)],invitation_hashes:["own-hash"],permission_ciphertext:"cipher",push_bootstrap_sent_at:"sent"};
const other={contact_surrogate:"fedcba9876543210",display_name:"Алина",local_is_canonical_a:false,current_outgoing_secret:"C".repeat(43),peer_proposed_keys:["D".repeat(43)],invitation_hashes:["other-hash"]};
test("existing identity + same name updates the existing contact and preserves spelling",()=>{
 const s=resolvePairwiseContactNameState({invitation:{invitation_id:"different-invite"},invitationHash:"own-hash",contacts:[own,other],name:" дамир "});
 assert.equal(s.existingContact,own);assert.equal(s.nameConflict,false);
 assert.equal(choosePairwiseContactDisplayName({requestedName:" дамир ",existingContact:own}),"Дамир");
});
test("existing identity + changed name supports rename and keep-current-name",()=>{
 const s=resolvePairwiseContactNameState({invitation:{invitation_id:"different-invite"},invitationHash:"own-hash",contacts:[own,other],name:"Новое имя"});
 assert.equal(s.existingContact,own);assert.equal(s.nameConflict,false);
 assert.equal(choosePairwiseContactDisplayName({requestedName:"Новое имя",existingContact:own}),"Новое имя");
 assert.equal(choosePairwiseContactDisplayName({requestedName:"Новое имя",existingContact:own,keepExistingName:true}),"Дамир");
});
test("new identity + free name is allowed",()=>{
 const s=resolvePairwiseContactNameState({invitation:{invitation_id:"new-invite"},invitationHash:"new-hash",contacts:[own,other],name:"Новый контакт"});
 assert.equal(s.existingContact,null);assert.equal(s.nameConflict,false);
 assert.equal(hasPairwiseContactNameConflict([own,other],"Новый контакт"),false);
});
test("new identity + occupied name is blocked with trim/case/NFC normalization",()=>{
 const s=resolvePairwiseContactNameState({invitation:{invitation_id:"new-invite"},invitationHash:"new-hash",contacts:[own,other],name:" АЛИНА "});
 assert.equal(s.nameConflict,true);assert.equal(hasPairwiseContactNameConflict([own,other],"Алина"),true);
 assert.equal(hasPairwiseContactNameConflict([own,other],"Свободное"),false);
 assert.equal(normalizePairwiseContactName("е\u0308"),normalizePairwiseContactName("ё"));
});
test("stable identity takes precedence over a name used by another record",()=>{
 const same={...own,display_name:"Алина"};
 const s=resolvePairwiseContactNameState({invitation:{invitation_id:"different-invite"},invitationHash:"own-hash",contacts:[same,other],name:"Алина"});
 assert.equal(s.existingContact,same);assert.equal(s.nameConflict,false);
});
test("final pre-save recheck detects a collision introduced after initial validation",()=>{
 const contacts=[own];assert.equal(hasPairwiseContactNameConflict(contacts,"Алина"),false);
 contacts.push(other);assert.equal(hasPairwiseContactNameConflict(contacts,"Алина"),true);
});

test("blank requested name preserves an existing contact name",()=>{
 assert.equal(choosePairwiseContactDisplayName({requestedName:"",existingContact:own}),"Дамир");
});
