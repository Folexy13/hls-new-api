/**
 * Works out which active ingredients a gallery product contains, so the same ingredient sold under
 * different names (Panadol, Paracetamol, Acetaminophen) is recognised as one. Most gallery products have
 * no verified label profile, so the product name has to be read as well as the structured ingredients.
 */
export interface IngredientIdentity {
  key: string;
  label: string;
  kind: 'medicine' | 'nutrient' | 'product';
}

interface IngredientSource {
  name: string;
  description?: string | null;
  clinicalProfile?: { activeIngredients: Array<{ name: string }> } | null;
}

// Medicines where taking two products with the same ingredient risks an overdose. Add brands here as they are stocked.
const MEDICINES: Array<[label: string, match: RegExp]> = [
  ['Paracetamol', /\b(paracetamol|acetaminophen|apap|panadol|tylenol|calpol|excedrin|co-?codamol)\b/i],
  ['Ibuprofen', /\b(ibuprofen|advil|nurofen|motrin|brufen)\b/i],
  ['Aspirin', /\b(aspirin|acetylsalicylic|disprin|excedrin)\b/i],
  ['Diclofenac', /\b(diclofenac|voltaren|cataflam)\b/i],
  ['Naproxen', /\b(naproxen|aleve)\b/i],
  ['Chlorpheniramine', /\b(chlorpheniramine|chlorphenamine|piriton)\b/i],
  ['Cetirizine', /\b(cetirizine|zyrtec)\b/i],
  ['Loratadine', /\b(loratadine|claritin)\b/i],
  ['Omeprazole', /\b(omeprazole|losec|prilosec)\b/i],
  ['Loperamide', /\b(loperamide|imodium)\b/i],
  ['Metformin', /\b(metformin|glucophage)\b/i],
  ['Amlodipine', /\b(amlodipine|norvasc)\b/i],
  ['Amoxicillin', /\b(amoxicillin|amoxycillin|amoxil|augmentin)\b/i],
  ['Artemether/Lumefantrine', /\b(artemether|lumefantrine|coartem)\b/i],
];

const NUTRIENTS: Array<[label: string, match: RegExp]> = [
  ['Vitamin A', /\bvitamin\s*a\b|\bretin(ol|yl)\b/i],
  ['Vitamin B6', /\b(vitamin\s*)?b6\b|\bpyridoxine\b/i],
  ['Vitamin B12', /\b(vitamin\s*)?b12\b|cobalamin\b/i],
  ['Vitamin C', /\bvitamin\s*c\b|\bascorbic\b/i],
  ['Vitamin D', /\bvitamin\s*d[23]?\b|\b(chole|ergo)calciferol\b/i],
  ['Vitamin E', /\bvitamin\s*e\b|\btocopher(ol|yl)\b/i],
  ['Vitamin K', /\bvitamin\s*k[12]?\b/i],
  ['Folate', /\bfolate\b|\bfolic\b/i],
  ['Iron', /\biron\b|\bferr(ous|ic)\b/i],
  ['Zinc', /\bzinc\b/i],
  ['Selenium', /\bselenium\b/i],
  ['Calcium', /\bcalcium\b/i],
  ['Magnesium', /\bmagnesium\b/i],
  ['Omega-3', /\bomega[\s-]*3\b|\bfish\s*oil\b|\bcod\s*liver\b/i],
];

const normalizeName = (value: string) =>
  value
    .toLowerCase()
    .replace(/\d+(\.\d+)?\s*(mg|mcg|µg|g|iu|ml)?\b/g, ' ')
    .replace(/\b(tablets?|capsules?|caplets?|softgels?|syrup|suspension|pack|sachets?)\b/g, ' ')
    .replace(/[^a-z]+/g, ' ')
    .trim();

function match(text: string, table: Array<[string, RegExp]>, kind: 'medicine' | 'nutrient'): IngredientIdentity[] {
  return table.filter(([, pattern]) => pattern.test(text)).map(([label]) => ({ key: label.toLowerCase(), label, kind }));
}

// A description may name a medicine only to warn about it ("do not take with paracetamol"), so those sentences are ignored.
const CAUTION = /\b(no|not|never|without|avoid|with|free|unlike|than|alternative|interact\w*|combin\w*)\b/i;

export function identifyIngredients(product: IngredientSource): IngredientIdentity[] {
  const found = new Map<string, IngredientIdentity>();
  const add = (items: IngredientIdentity[]) => items.forEach((item) => found.set(item.key, item));
  const read = (text: string) => [...match(text, MEDICINES, 'medicine'), ...match(text, NUTRIENTS, 'nutrient')];

  for (const { name } of product.clinicalProfile?.activeIngredients || []) {
    const known = read(name);
    const key = name.trim().toLowerCase();
    if (known.length) add(known);
    else if (key) add([{ key, label: name.trim(), kind: 'nutrient' }]);
  }
  add(read(product.name));

  if (!found.size) {
    const sentences = (product.description || '').split(/[.;!\n]+/).filter((sentence) => !CAUTION.test(sentence));
    add(match(sentences.join('. '), MEDICINES, 'medicine'));
  }
  // Nothing recognised: two listings with the same name are still the same product.
  if (!found.size) {
    const name = normalizeName(product.name);
    if (name) add([{ key: `product:${name}`, label: product.name.trim(), kind: 'product' }]);
  }
  return [...found.values()];
}
