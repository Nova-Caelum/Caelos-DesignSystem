// The files of token_catalog/ that the card check and its callers read by name.
export const catalog = 'token_catalog';
export const olderFile = `${catalog}/older-recipes.json`;
export const allowancesFile = `${catalog}/card-rules.exceptions.json`;
export const notBuiltFile = `${catalog}/cards-not-built.json`;
// It describes the older recipes and holds none. scripts/check-recipes.mjs has its rules.
export const schemaFile = `${catalog}/recipe.schema.json`;
