import ShopModel from "./shop-model.js";
import { lockedStock } from "./stock.js";

const MODULE_ID = "eclipsephase-shop";
const SHOP_TYPE = `${MODULE_ID}.shop`;
const LEGACY_SHOP_TYPE = "shop";
// Marks the creation of a migrated shop, which keeps its own picture and token settings.
export const MIGRATION_OPTION = "eclipsephaseShopMigration";
const GENERAL_CHAT_MESSAGE = "systems/eclipsephase/templates/chat/general-chat-message.html";

/**
 * The data a legacy shop is made anew from: all it stored, on this module's type, its settings run
 * through the shop's own schema.
 * @param {Object} source - The legacy shop as it is stored
 * @returns {Object} The data of the shop that takes its place
 */
export function shopReplacement(source) {
  const data = foundry.utils.deepClone(source);
  return { ...data, type: SHOP_TYPE, system: ShopModel.cleanData(data.system ?? {}) };
}

/**
 * The world's legacy shops as they are stored. The system has no shop type of its own any more, so
 * Foundry keeps them among the actors it could not load.
 * @returns {Object[]} Their stored data
 */
export function legacyWorldShops() {
  return [...game.actors.invalidDocumentIds]
    .map(id => game.actors.getInvalid(id, { strict: false }))
    .filter(actor => actor?.type === LEGACY_SHOP_TYPE)
    .map(actor => actor.toObject());
}

/**
 * The legacy shops one actor compendium holds, as they are stored.
 * @param {CompendiumCollection} pack - An actor compendium
 * @returns {Promise<Object[]>} Their stored data
 */
export async function legacyPackShops(pack) {
  const ids = pack.index.filter(entry => entry.type === LEGACY_SHOP_TYPE).map(entry => entry._id);
  if (!ids.length) return [];
  return (await pack.getDocuments({ _id__in: ids })).map(actor => actor.toObject());
}

/**
 * Makes one legacy shop anew on this module's type, under its old id, so its tokens, its stock and
 * its owners stay. Foundry cannot update an actor it could not load, so the old one is deleted and
 * the new one created in a single request, which the server refuses as a whole when either part
 * would fail. The creation is tried dry first: a batch drops a part its own client refuses and
 * would send the deletion alone.
 * @param {Object} source - The legacy shop as it is stored
 * @param {CompendiumCollection|null} [pack] - The compendium holding it, none for a world actor
 * @returns {Promise<Boolean>} Whether the shop now carries this module's type
 */
export async function remakeShop(source, pack = null) {
  const cls = getDocumentClass("Actor");
  const where = pack ? { pack: pack.collection } : {};
  const create = { ...where, keepId: true, keepEmbeddedIds: true, [MIGRATION_OPTION]: true };
  try {
    const trial = { ...create, dryRun: true };
    await cls.createDocuments([shopReplacement(source)], trial);
    if (!trial.data.length) return false;
    await foundry.documents.modifyBatch([
      { action: "delete", documentName: "Actor", ids: [source._id], ...where },
      { action: "create", documentName: "Actor", data: [shopReplacement(source)], ...create }
    ]);
  } catch (error) {
    console.error(`Eclipse Phase Shops | "${source.name}" could not be migrated:`, error);
  }
  const made = pack ? await pack.getDocument(source._id) : game.actors.get(source._id);
  if (made?.type === SHOP_TYPE) return true;
  console.error(`Eclipse Phase Shops | "${source.name}" is still a legacy shop. Its stored data:`, source);
  return false;
}

/**
 * Makes anew every legacy shop of one place, opening a locked compendium for as long as it takes.
 * @param {Object[]} sources - The legacy shops as they are stored
 * @param {CompendiumCollection|null} [pack] - The compendium holding them, none for the world
 * @returns {Promise<String[]>} The names of the shops that could not be migrated
 */
async function remakeShops(sources, pack = null) {
  const locked = !!pack?.locked;
  if (locked) await pack.configure({ locked: false });
  const failed = [];
  for (const source of sources) {
    if (!(await remakeShop(source, pack))) failed.push(source.name);
  }
  if (locked) await pack.configure({ locked: true });
  return failed;
}

/**
 * Tells the GMs which shops still stock a drug offering several forms. A pack holds one form since
 * system 2.7, and such a drug cannot be bought until the GM settles its form on the stock item.
 * @returns {Promise<ChatMessage|null>} The notice, or null when no shop is affected
 */
export async function noticeDrugsWithoutForm() {
  const lines = game.actors
    .filter(actor => actor.type === SHOP_TYPE)
    .map(shop => ({ shop, names: Object.keys(lockedStock(shop)).map(id => shop.items.get(id)?.name).filter(Boolean) }))
    .filter(entry => entry.names.length)
    .map(entry => `<b>${entry.shop.name}</b>: ${entry.names.join(", ")}`);
  if (!lines.length) return null;

  const content = await foundry.applications.handlebars.renderTemplate(GENERAL_CHAT_MESSAGE, {
    type: "general",
    headline: game.i18n.localize("ep2e.shop.migration.drugFormHeadline"),
    boxDetail: [game.i18n.localize("ep2e.shop.migration.drugFormDetail"), ...lines].join("<br>")
  });
  return ChatMessage.create({ content, whisper: ChatMessage.getWhisperRecipients("GM").map(user => user.id) });
}

/**
 * Converts every legacy shop of the world and of its own actor compendiums, and names the drugs
 * left without a form, once per module version.
 * @returns {Promise<void>} Resolves once the migration has run or was skipped
 */
export async function runShopMigration() {
  if (!game.user.isGM) return;
  if (game.settings.get(MODULE_ID, "migrationVersion") === game.modules.get(MODULE_ID).version) return;

  const places = [{ sources: legacyWorldShops(), pack: null }];
  for (const pack of game.packs.filter(each => each.documentName === "Actor" && each.metadata.packageType === "world")) {
    places.push({ sources: await legacyPackShops(pack), pack });
  }
  const count = places.reduce((sum, place) => sum + place.sources.length, 0);
  if (count) {
    const failed = [];
    for (const place of places) failed.push(...await remakeShops(place.sources, place.pack));
    if (failed.length) {
      ui.notifications.error(game.i18n.format("ep2e.shop.migration.failed", { shops: failed.join(", ") }));
      return;
    }
    ui.notifications.info(game.i18n.format("ep2e.shop.migration.done", { count }));
  }
  await noticeDrugsWithoutForm();

  await game.settings.set(MODULE_ID, "migrationVersion", game.modules.get(MODULE_ID).version);
}
