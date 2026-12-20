import { shopReplacement, legacyWorldShops, legacyPackShops, remakeShop, runShopMigration, MIGRATION_OPTION } from "../../module/migration.js";
import { makeShop, makeActor, resetWorld } from "../setup/factories.js";

const SHOP_TYPE = "eclipsephase-shop.shop";
const MODULE_ID = "eclipsephase-shop";
const { MockPack, batches, notifications } = global.__shop;

/**
 * A shop from before the module, as Foundry stores it.
 * @param {Object} [data] - Fields laid over the stored data
 * @returns {Object} The stored data
 */
function legacySource(data = {}) {
  return {
    _id: "legacyshop000001",
    name: "Old Shop",
    type: "shop",
    img: "worlds/test/shop.webp",
    ownership: { default: 0, user0000000000002: 3 },
    flags: { eclipsephase: { characterState: { buyer1: { loyalty: { value: 40 } } } } },
    prototypeToken: { actorLink: true },
    system: { loyaltyBarMax: 77, acceptsSales: false },
    items: [{ _id: "stockitem0000001", name: "Stocked Gear", type: "gear", system: { cost: "minor" } }],
    ...data
  };
}

/**
 * Puts stored data among the actors a collection could not load.
 * @param {Object} collection - The world's actors or a compendium
 * @param {Object} source - The stored data
 * @returns {Object} The stored data
 */
function unloadable(collection, source) {
  collection.invalidSources.set(source._id, source);
  return source;
}

/**
 * A compendium registered in the world.
 * @param {Object} [options] - collection, packageType, locked, documentName
 * @returns {Object} The compendium
 */
function makePack(options = {}) {
  const pack = new MockPack({ collection: "world.shops", ...options });
  game.packs.set(pack.collection, pack);
  return pack;
}

beforeEach(() => {
  resetWorld();
  game.user.isGM = true;
  game.settings.register(MODULE_ID, "migrationVersion", { default: "" });
  game.eclipsephase.api.drugs = { needsVectorChoice: () => false };
  game.eclipsephase.api.actors = { needsMunitionChoice: () => ({ size: false, payload: false }) };
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the data a legacy shop is made anew from", () => {
  test("it carries this module's type", () => {
    expect(shopReplacement(legacySource()).type).toEqual(SHOP_TYPE);
  });

  test("id, name, picture, owners, flags, token settings and stock stay as they were", () => {
    const source = legacySource();
    const { type, system, ...rest } = shopReplacement(source);
    const { type: oldType, system: oldSystem, ...stored } = source;
    expect(rest).toEqual(stored);
  });

  test("the stored settings stay and the schema fills in the rest", () => {
    const { system } = shopReplacement(legacySource());
    expect(system.loyaltyBarMax).toEqual(77);
    expect(system.acceptsSales).toBe(false);
    expect(system.schemaVersion).toEqual(1);
    expect(system.sellLimitMaxItems).toEqual(0);
  });

  test("a shop that stored no settings at all starts on the schema's defaults", () => {
    const { system } = shopReplacement(legacySource({ system: {} }));
    expect(system.loyaltyBarMax).toEqual(100);
    expect(system.acceptsSales).toBe(true);
  });

  test("the stored data itself is left untouched", () => {
    const source = legacySource();
    shopReplacement(source);
    expect(source).toEqual(legacySource());
  });
});

describe("finding the legacy shops", () => {
  test("the world's are among the actors Foundry could not load", () => {
    unloadable(game.actors, legacySource());
    expect(legacyWorldShops().map(source => source._id)).toEqual(["legacyshop000001"]);
  });

  test("they come as stored, stock included", () => {
    unloadable(game.actors, legacySource());
    const [found] = legacyWorldShops();
    expect(found.type).toEqual("shop");
    expect(found.items.map(item => item.name)).toEqual(["Stocked Gear"]);
    expect(found.ownership).toEqual({ default: 0, user0000000000002: 3 });
  });

  test("another actor Foundry could not load is none of the shop's business", () => {
    unloadable(game.actors, legacySource({ _id: "brokenactor00001", type: "starship" }));
    expect(legacyWorldShops()).toEqual([]);
  });

  test("a shop on the module's type is no legacy shop", () => {
    makeShop();
    expect(legacyWorldShops()).toEqual([]);
  });

  test("a compendium's are read off its index and loaded alone", async () => {
    const pack = makePack();
    unloadable(pack, legacySource());
    const kept = makeActor({ type: "npc", name: "Clerk" });
    game.actors.delete(kept.id);
    pack.set(kept.id, kept);

    const found = await legacyPackShops(pack);
    expect(found.map(source => source.name)).toEqual(["Old Shop"]);
    expect(pack.loads).toEqual([{ _id__in: ["legacyshop000001"] }]);
  });

  test("a compendium without legacy shops is not loaded", async () => {
    const pack = makePack();
    expect(await legacyPackShops(pack)).toEqual([]);
    expect(pack.loads).toEqual([]);
  });
});

describe("making one legacy shop anew", () => {
  test("the old actor goes and the new one comes in a single batch, under the old id", async () => {
    const source = unloadable(game.actors, legacySource());
    expect(await remakeShop(source)).toBe(true);

    expect(batches).toHaveLength(1);
    const [remove, create] = batches[0];
    expect(remove).toEqual({ action: "delete", documentName: "Actor", ids: ["legacyshop000001"] });
    expect(create.action).toEqual("create");
    expect(create.keepId).toBe(true);
    expect(create.keepEmbeddedIds).toBe(true);
    expect(create.data.map(data => [data._id, data.type])).toEqual([["legacyshop000001", SHOP_TYPE]]);
  });

  test("afterwards the world holds the shop as a loaded actor with its stock", async () => {
    const source = unloadable(game.actors, legacySource());
    await remakeShop(source);

    const shop = game.actors.get("legacyshop000001");
    expect(shop.type).toEqual(SHOP_TYPE);
    expect(shop.items.map(item => item.name)).toEqual(["Stocked Gear"]);
    expect(game.actors.invalidDocumentIds.has("legacyshop000001")).toBe(false);
  });

  test("the creation is marked, so the shop keeps its own picture and token settings", async () => {
    const source = unloadable(game.actors, legacySource());
    await remakeShop(source);
    expect(batches[0][1][MIGRATION_OPTION]).toBe(true);
  });

  test("a compendium's shop is made anew inside its compendium", async () => {
    const pack = makePack();
    const source = unloadable(pack, legacySource());
    expect(await remakeShop(source, pack)).toBe(true);

    expect(batches[0].map(operation => operation.pack)).toEqual(["world.shops", "world.shops"]);
    expect(pack.get("legacyshop000001").type).toEqual(SHOP_TYPE);
    expect(game.actors.get("legacyshop000001")).toBeUndefined();
  });

  test("a creation the client refuses sends nothing, so the old shop is never deleted alone", async () => {
    const source = unloadable(game.actors, legacySource());
    jest.spyOn(Actor, "createDocuments").mockImplementation(async (data, operation) => {
      operation.data = [];
      return [];
    });

    expect(await remakeShop(source)).toBe(false);
    expect(batches).toEqual([]);
    expect(game.actors.invalidDocumentIds.has("legacyshop000001")).toBe(true);
  });

  test("the creation is tried dry before anything is sent", async () => {
    const source = unloadable(game.actors, legacySource());
    const trial = jest.spyOn(Actor, "createDocuments");
    await remakeShop(source);

    expect(trial).toHaveBeenCalledTimes(1);
    const [data, operation] = trial.mock.calls[0];
    expect(data[0].type).toEqual(SHOP_TYPE);
    expect(operation.dryRun).toBe(true);
    expect(operation.keepId).toBe(true);
  });

  test("a failing batch is reported as a failure, with the stored data in the console", async () => {
    const source = unloadable(game.actors, legacySource());
    jest.spyOn(foundry.documents, "modifyBatch").mockRejectedValue(new Error("server refused"));

    expect(await remakeShop(source)).toBe(false);
    expect(console.error.mock.calls.some(call => call.includes(source))).toBe(true);
  });

  test("a batch that changed nothing is reported as a failure", async () => {
    const source = unloadable(game.actors, legacySource());
    jest.spyOn(foundry.documents, "modifyBatch").mockResolvedValue([]);
    expect(await remakeShop(source)).toBe(false);
  });
});

describe("the migration as a whole", () => {
  test("a player's client does nothing", async () => {
    game.user.isGM = false;
    unloadable(game.actors, legacySource());
    await runShopMigration();
    expect(batches).toEqual([]);
    expect(game.settings.get(MODULE_ID, "migrationVersion")).toEqual("");
  });

  test("the world's legacy shops and those of its own compendiums are made anew and counted", async () => {
    unloadable(game.actors, legacySource());
    const pack = makePack();
    unloadable(pack, legacySource({ _id: "legacyshop000002", name: "Packed Shop" }));

    await runShopMigration();

    expect(game.actors.get("legacyshop000001").type).toEqual(SHOP_TYPE);
    expect(pack.get("legacyshop000002").type).toEqual(SHOP_TYPE);
    expect(notifications.info).toEqual([`ep2e.shop.migration.done ${JSON.stringify({ count: 2 })}`]);
    expect(notifications.error).toEqual([]);
  });

  test("it stamps the module's version and does not run again", async () => {
    unloadable(game.actors, legacySource());
    await runShopMigration();
    expect(game.settings.get(MODULE_ID, "migrationVersion")).toEqual(game.modules.get(MODULE_ID).version);

    unloadable(game.actors, legacySource({ _id: "legacyshop000003" }));
    await runShopMigration();
    expect(batches).toHaveLength(1);
  });

  test("a compendium that came with a module or the system is left alone", async () => {
    const pack = makePack({ collection: "some-module.shops", packageType: "module" });
    unloadable(pack, legacySource());
    await runShopMigration();
    expect(batches).toEqual([]);
    expect(pack.loads).toEqual([]);
  });

  test("a compendium of another document type is left alone", async () => {
    const pack = makePack({ collection: "world.gear", documentName: "Item" });
    unloadable(pack, legacySource());
    await runShopMigration();
    expect(batches).toEqual([]);
  });

  test("a locked compendium is opened for the migration and locked again", async () => {
    const pack = makePack({ locked: true });
    unloadable(pack, legacySource());
    await runShopMigration();

    expect(pack.get("legacyshop000001").type).toEqual(SHOP_TYPE);
    expect(pack.lockChanges).toEqual([false, true]);
    expect(pack.locked).toBe(true);
  });

  test("a compendium without legacy shops keeps its lock untouched", async () => {
    const pack = makePack({ locked: true });
    await runShopMigration();
    expect(pack.lockChanges).toEqual([]);
  });

  test("a shop that could not be made anew is named, and the migration runs again next time", async () => {
    unloadable(game.actors, legacySource());
    jest.spyOn(foundry.documents, "modifyBatch").mockRejectedValue(new Error("server refused"));

    await runShopMigration();

    expect(notifications.error).toEqual([`ep2e.shop.migration.failed ${JSON.stringify({ shops: "Old Shop" })}`]);
    expect(notifications.info).toEqual([]);
    expect(game.settings.get(MODULE_ID, "migrationVersion")).toEqual("");
  });

  test("a world without legacy shops is stamped without a word", async () => {
    makeShop();
    await runShopMigration();
    expect(batches).toEqual([]);
    expect(notifications.info).toEqual([]);
    expect(game.settings.get(MODULE_ID, "migrationVersion")).toEqual(game.modules.get(MODULE_ID).version);
  });
});
