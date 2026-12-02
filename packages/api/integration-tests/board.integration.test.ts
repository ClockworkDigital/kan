import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  boards,
  cards,
  lists,
  users,
  workspaceMembers,
  workspaces,
} from "@kan/db/schema";

import type { TestDbClient } from "./test-db";
import { boardRouter } from "../src/routers/board";
import { workspaceRouter } from "../src/routers/workspace";
import { createTestDb, seedTestData } from "./test-db";

type Seed = Awaited<ReturnType<typeof seedTestData>>;

let db: TestDbClient;
beforeAll(async () => {
  db = await createTestDb();
}, 30000);

async function fixture(run: (tx: TestDbClient, seed: Seed) => Promise<void>) {
  const rollback = new Error("Rollback fixture");
  await expect(
    db.transaction(async (tx) => {
      const client = tx as unknown as TestDbClient;
      await run(client, await seedTestData(client));
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

const caller = (tx: TestDbClient, user: Seed["user"]) =>
  boardRouter.createCaller({ db: tx, user, headers: new Headers() } as never);

let uid = 0;
const publicId = () => `bo${String(++uid).padStart(10, "0")}`;

async function addBoard(tx: TestDbClient, workspaceId: number, name: string) {
  const id = publicId();
  const [board] = await tx
    .insert(boards)
    .values({ publicId: id, name, slug: id, workspaceId })
    .returning();
  assert.ok(board);
  return board;
}

it("searches exact GitHub and workspace tickets while keeping plain numbers as titles", async () =>
  fixture(async (tx, { user, workspace }) => {
    await tx
      .update(workspaces)
      .set({ cardPrefix: "TAI" })
      .where(eq(workspaces.id, workspace.id));
    const board = await addBoard(tx, workspace.id, "GitHub Issues");
    const [list] = await tx
      .insert(lists)
      .values({
        publicId: publicId(),
        name: "Open",
        index: 0,
        boardId: board.id,
      })
      .returning();
    assert(list);

    const kan = {
      publicId: publicId(),
      index: 0,
      title: "Kan issue",
      cardNumber: 127,
      listId: list.id,
      githubRepository: "clockworkdigital/kan",
      githubIssueNumber: 49,
    };
    const other = {
      ...kan,
      publicId: publicId(),
      index: 1,
      title: "Other issue",
      cardNumber: 128,
      githubRepository: "clockworkdigital/other",
    };
    const local = {
      publicId: publicId(),
      index: 2,
      title: "49",
      listId: list.id,
    };
    await tx
      .insert(cards)
      .values([
        kan,
        other,
        local,
        { ...kan, publicId: publicId(), deletedAt: new Date() },
      ]);

    const api = workspaceRouter.createCaller({
      db: tx,
      user,
      headers: new Headers(),
    } as never);
    const search = (query: string) =>
      api.search({ workspacePublicId: workspace.publicId, query });
    const ids = async (query: string) =>
      (await search(query)).map((item) => item.publicId).sort();

    expect(await ids("#49")).toEqual([kan.publicId, other.publicId].sort());
    expect(await search(" KaN#49 ")).toMatchObject([
      {
        publicId: kan.publicId,
        githubRepository: "clockworkdigital/kan",
        githubIssueNumber: 49,
      },
    ]);
    expect(await ids("TAI-127")).toEqual([kan.publicId]);
    expect(await ids("49")).toEqual([local.publicId]);
    expect(await ids("kan#2147483648")).toEqual([]);
    expect(await ids("TAI-2147483648")).toEqual([]);
  }));

describe("board priority order", () => {
  it("logs who moved which board, from and to which rank", async () =>
    fixture(async (tx, seed) => {
      const api = caller(tx, seed.user);
      const workspacePublicId = seed.workspace.publicId;
      const a = await addBoard(tx, seed.workspace.id, "Alpha");
      const b = await addBoard(tx, seed.workspace.id, "Bravo");
      const c = await addBoard(tx, seed.workspace.id, "Charlie");
      const order = (...boards: { publicId: string }[]) =>
        boards.map((board) => board.publicId);

      await api.reorder({
        workspacePublicId,
        boardPublicIds: order(c, a, b),
        movedBoardPublicId: c.publicId,
      });
      await api.reorder({
        workspacePublicId,
        boardPublicIds: order(a, c, b),
        movedBoardPublicId: a.publicId,
      });
      // Dropping a board where it already was logs nothing.
      await api.reorder({
        workspacePublicId,
        boardPublicIds: order(a, c, b),
        movedBoardPublicId: b.publicId,
      });

      const history = await api.priorityHistory({ workspacePublicId });
      expect(
        history.map(({ boardName, fromRank, toRank, changedByName }) => ({
          boardName,
          fromRank,
          toRank,
          changedByName,
        })),
      ).toEqual([
        {
          boardName: "Alpha",
          fromRank: 2,
          toRank: 1,
          changedByName: seed.user.name,
        },
        {
          boardName: "Charlie",
          fromRank: null,
          toRank: 1,
          changedByName: seed.user.name,
        },
      ]);
    }));

  it("lists ranked boards first, in the saved order", async () =>
    fixture(async (tx, seed) => {
      const api = caller(tx, seed.user);
      const workspacePublicId = seed.workspace.publicId;
      const a = await addBoard(tx, seed.workspace.id, "Alpha");
      await addBoard(tx, seed.workspace.id, "Bravo");
      const c = await addBoard(tx, seed.workspace.id, "Charlie");
      const names = async () =>
        (await api.all({ workspacePublicId })).map((board) => board.name);

      expect(await names()).toEqual(["Alpha", "Bravo", "Charlie"]);

      // Another workspace's board in the list must not be touched.
      const [other] = await tx
        .insert(workspaces)
        .values({
          publicId: publicId(),
          name: "Other",
          slug: publicId(),
          createdBy: seed.user.id,
        })
        .returning();
      assert.ok(other);
      const foreign = await addBoard(tx, other.id, "Foreign");
      await api.reorder({
        workspacePublicId,
        boardPublicIds: [c.publicId, foreign.publicId, a.publicId],
        movedBoardPublicId: c.publicId,
      });
      expect(await names()).toEqual(["Charlie", "Alpha", "Bravo"]);
      expect(
        (
          await tx.query.boards.findFirst({
            where: (board, { eq }) => eq(board.id, foreign.id),
          })
        )?.index,
      ).toBeNull();
    }));

  it("forbids reordering without board:edit", async () =>
    fixture(async (tx, seed) => {
      const [guest] = await tx
        .insert(users)
        .values({
          ...seed.user,
          id: crypto.randomUUID(),
          email: `${publicId()}@example.test`,
        })
        .returning();
      assert.ok(guest);
      await tx.insert(workspaceMembers).values({
        publicId: publicId(),
        workspaceId: seed.workspace.id,
        userId: guest.id,
        email: guest.email,
        createdBy: seed.user.id,
        role: "guest",
        status: "active",
      });
      await expect(
        caller(tx, guest).reorder({
          workspacePublicId: seed.workspace.publicId,
          boardPublicIds: [],
          movedBoardPublicId: "bo0000000000",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }));
});
