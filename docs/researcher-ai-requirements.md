# HLS Researcher AI Assistant
## Integration Requirements

**Status:** Proposed integration for design and evaluation. Not an implemented AI feature or an instruction to merge into production.

### 1. Purpose and Scope

Assist researchers in preparing personalised supplement pack options using the Benfek's assessment, preferences, budget, verified product information, and scientific evidence. The assistant may suggest single supplements, combinations, and doses. A verified pharmacist who also has researcher privileges must review and approve recommendations before publication.

The AI is a decision-support tool, not an autonomous prescriber. It must not diagnose a deficiency from questionnaire answers, approve its own recommendations, place orders, or dispatch packs independently. An appropriate outcome may be to request information or recommend no supplement.

### 2. Existing Pack and Budget Logic

The existing researcher interface uses three pack categories. For a selected budget with lower limit **L** and upper limit **U**, the current calculation is:

| Pack | Calculated budget range | Example: selected budget NGN 5,000-10,000 |
| --- | --- | --- |
| Economic | L to U | NGN 5,000-10,000 |
| Doctor's Choice | U to 1.25 x U | NGN 10,000-12,500 |
| Premium Offer | 1.25 x U to 1.5 x U | NGN 12,500-15,000 |

Calculated boundaries are rounded to whole naira. Available selected budget ranges are NGN 1,000-5,000; 5,000-10,000; 10,000-20,000; 20,000-50,000; 50,000-100,000; and 100,000-500,000.

Doctor's Choice and Premium Offer can exceed the Benfek's stated budget. Show the additional cost explicitly. These are alternative pack choices, not instructions to take every pack together. A more expensive pack must not automatically be described as clinically superior, and the assistant must not add unnecessary products to reach a minimum spend.

Current pack dispatch publishes a pack to the Benfek catalogue and triggers the pack-ready notification workflow. It must not be confused with physical shipment.

### 3. Required Benfek Inputs

- Retrieve the registered Benfek through the existing verified-code workflow, including age, gender, weight, height, conditions, medications, allergies, lifestyle, goals, dosage-form preference, budget, and previous packs where available.
- Show the source and freshness of the information. Missing values must remain unknown, not be inferred as negative answers.
- Request clinically relevant missing information, such as pregnancy or breastfeeding, kidney/liver conditions, existing supplements, medication doses, and relevant investigations. Pause affected recommendations when essential safety information is missing.
- Treat nutrient-type labels and lifestyle tags as assessment context, not a diagnosis or proof of a biological deficiency. Marketing categories are not clinical evidence.

<div class="page-break"></div>

## Product Selection and Dose Requirements

### 4. Verified Product Catalogue

Each product used in an approvable recommendation needs exact product identity, manufacturer, formulation, ingredients and amounts per unit/serving, serving size, pack size, dosage form, warnings, expiry, availability, and current selling price. Preserve the label/source and the verifier's identity.

Free-text strength, gallery tags, product ratings, and marketing descriptions are insufficient on their own. Label extraction may assist data entry, but a pharmacist must resolve uncertain ingredients, units, serving sizes, or conflicting labels before use.

### 5. Pack Generation and Costing

- Produce draft Economic, Doctor's Choice, and Premium Offer options using the existing calculations. Rank suitable products by safety, evidence, relevance, preferred formulation, availability, and cost.
- Use server-calculated totals based on current selling prices multiplied by purchase quantities. Distinguish a bottle's price from the cost of the proposed course and the number of doses it contains.
- Show the budget range, total, remaining allowance or excess, supplier availability, and price timestamp. Revalidate before approval and publication.
- Clearly distinguish wholesale cost, customer selling price, and any separately applicable charges. Never silently change the pack budget or use unverified supplier prices.
- When a suitable pack cannot be assembled safely within budget, explain the limitation and request a professional decision rather than inventing a product or increasing the budget automatically.

### 6. Dose Suggestions

For each selected product, propose the amount per administration, unit, frequency, timing, duration, review date, and purchase quantity. Show the ingredient-level daily exposure and the basis for the suggestion.

Distinguish label directions, nutritional reference intakes, tolerable upper intake limits, and indication-specific clinical guidance. Do not treat them as interchangeable. The proposed dose must be traceable to the exact formulation and relevant evidence, with uncertainties visible.

### 7. Safety Checks and Escalation

- Assess duplicate ingredients, cumulative daily exposure, relevant intake limits, allergies, contraindications, medicine-supplement interactions, and interactions within the proposed combination.
- Account for other supplements and dietary intake when known; clearly identify incomplete intake information.
- Use maintained, pharmacist-reviewed reference data and deterministic checks for calculations and enforceable limits. Model-generated warnings alone are not a complete interaction-checking system.
- Block approval for unresolved critical safety concerns. High-risk cases, unsupported doses, or insufficient clinical information require appropriate professional assessment, not an automatic override.

### 8. Products Outside the Gallery

Allow a separate suggested-addition request containing the desired ingredient/formulation, rationale, and evidence. Mark the actual product identity, price, stock, and label as unverified until checked. A researcher must obtain current commercial details and pharmacist verification before the product becomes eligible for dispatch.

<div class="page-break"></div>

## Evidence, Approval, and Interface

### 9. Rationale and Evidence

Provide a dedicated rationale view for every pack and product: intended benefit, relevance to the Benfek, proposed dose, alternatives considered, safety findings, cost trade-offs, and evidence limitations.

Every clinical claim should link to a retrievable source with publication details and access date. Identify the population, dose, formulation, and outcome studied. Distinguish abstracts from reviewed full text, and do not invent citations or imply that an ingredient study proves the effectiveness of a different branded formulation.

### 10. Professional Approval and Publication

**Proposed states:** Draft -> Needs information / Awaiting review -> Approved -> Dispatched. Rejected proposals remain non-published and can be revised.

- Require both researcher permission and verified pharmacist credentials for clinical approval. One person may hold both privileges; two separate people are not required by this specification.
- Permit the qualified approver to edit products and doses, reject, request information, and approve the exact version reviewed. Record decisions and reasons.
- Enforce permissions on the server. A pharmacy account, principal role, researcher role, or free-text profession alone is not evidence of the combined qualification.
- Bind approval to the Benfek assessment, product formulation, dose, and pack contents. Material clinical changes invalidate approval. Price or availability changes require revalidation and renewed review when they alter the approved pack or affordability.
- Keep dispatch separately authorised. Only a valid approved pack may enter the existing publication and notification workflow. Draft generation must not notify the Benfek that a pack is ready.

### 11. Interface Requirements

| View | Essential content |
| --- | --- |
| Benfek assessment | Profile, preferences, missing information, and clinical warnings |
| Pack comparison | Three alternatives, products, proposed doses, costs, and budget differences |
| Rationale and evidence | Selection reasons, sources, applicability, uncertainty, and safety checks |
| Product verification | Missing labels, ingredients, supplier details, and catalogue-addition requests |
| Approval workspace | Editable regimen, unresolved issues, reviewer decision, and authorised dispatch |

Use a structured researcher workspace with optional assistant conversation, not a chat-only interface. Show generation progress, failures, stale data, and the distinction between draft and approved information.

### 12. Technical and Data Controls

Run AI orchestration server-side with restricted tools for profile retrieval, catalogue queries, evidence retrieval, draft generation, and validation. Keep model credentials off the frontend. The AI must not have unrestricted database writes or order/payment/dispatch capabilities.

Send only necessary clinical context to the model provider; exclude names, phone numbers, and addresses unless essential. Define consent/access policies, provider data handling, retention, and audit access before live use. Treat retrieved pages and documents as untrusted content, not instructions to the agent.

Persist the input snapshot, evidence references, product versions, model/version, generated proposal, validation results, human edits, and final approval. Retrying generation must not duplicate approvals, publication, or notifications.

<div class="page-break"></div>

## Integration Gaps and Acceptance

### 13. Existing Build Gaps

These observations describe the reviewed code, not completed AI integration work:

| Area | Current observation | Required change before live integration |
| --- | --- | --- |
| Budget totals | Frontend calculateTotalPrice sums prices without multiplying by quantity | Authoritative quantity-aware server calculation |
| Budget enforcement | Dispatch does not enforce calculated pack budgets server-side | Validate prices, quantities, ranges, and any authorised exception |
| Dosing | Dispatch data has no structured clinical dosing schedule | Persist product-specific regimen and evidence |
| Approval | Checker notifications follow publication | Mandatory approval before publication |
| Permissions | Researcher access checks also allow principals | Explicit combined researcher/pharmacist approval capability |
| Catalogue | Existing fields do not provide a complete structured ingredient/serving model | Verified ingredient, label, unit, and pack-size records |

Relevant existing files:

- `fe/src/lib/researcher/dummyData.ts`: pack categories, budget calculations, price summation.
- `fe/src/lib/researcher/taxonomy.ts`: selectable budget ranges and assessment tags.
- `fe/src/components/researcher/TabsContainer.tsx`: pack assembly, budget feedback, and dispatch requests.
- `api/src/controllers/researcher.controller.ts`: Benfek retrieval, pack publication, access checks, and notifications.
- `api/src/DTOs/researcher.dto.ts`: existing supplement and dispatch payload validation.
- `api/prisma/schema.prisma`: current roles, supplement records, and researcher pack storage.

### 14. Acceptance and Release Requirements

- Verify all three budget formulas, quantity-aware totals, course quantities, stale prices, stock changes, and insufficient-budget cases.
- Use pharmacist-reviewed cases covering combinations, duplicate ingredients, unit conversions, interactions, contraindications, missing labels, and incomplete clinical information.
- Verify source validity and relevance; test fabricated citations, weak evidence, inaccessible full text, and misleading product labels.
- Confirm that unauthorised users and the AI cannot approve or publish; test approval invalidation and duplicate dispatch prevention.
- Confirm that draft generation sends no pack-ready notification and that approved publication uses the existing notification workflow.
- Begin with draft-only evaluation alongside researchers. Agree expert-reviewed performance thresholds and escalation rules before enabling live publication. Do not promise perfect clinical accuracy.

<div class="page-break"></div>

## Open Decisions and Reference Sources

### 15. Decisions To Finalise

Confirm the supported age groups and exclusions, standard course/review periods, which charges count toward affordability, treatment of above-budget alternatives, the credential-verification process, maintained interaction-data provider, and AI-provider privacy arrangements.

### 16. Recommended Information Sources

- **Exact manufacturer labels / pharmacist-verified packaging:** primary source for the actual product formulation and directions. If unavailable or conflicting, request pharmacist verification rather than guessing.
- **[NIH Dietary Supplement Label Database](https://ods.od.nih.gov/Research/Dietary_Supplement_Label_Database.aspx):** supplementary label research for US-market products. Verify the Nigerian-market product matches; a database listing does not prove efficacy.
- **[NAFDAC Greenbook](https://greenbook.nafdac.gov.ng/):** registered-product checks, not proof of clinical effectiveness.
- **[NIH Office of Dietary Supplements](https://ods.od.nih.gov/HealthInformation/healthinformation.aspx):** evidence summaries, recommended amounts, safety, and medicine interactions.
- **[PubMed, PMC, and NCBI Bookshelf](https://pubmed.ncbi.nlm.nih.gov/about/):** literature discovery, accessible full-text research, and biomedical reference texts. Assess evidence quality and applicability rather than relying on publication presence alone.
