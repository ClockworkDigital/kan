import { and, desc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";

import type { dbClient } from "@kan/db/client";
import { boards, cards, factoryJobs, lists, workspaces } from "@kan/db/schema";
import { generateUID } from "@kan/shared";

const summaryColumns = {
  publicId: factoryJobs.publicId,
  repository: factoryJobs.repository,
  runKey: factoryJobs.runKey,
  revision: factoryJobs.revision,
  snapshot: factoryJobs.snapshot,
  updatedAt: factoryJobs.updatedAt,
  restart: factoryJobs.restart,
};

export async function publish(
  db: dbClient,
  input: Pick<
    typeof factoryJobs.$inferInsert,
    | "workspaceId"
    | "repository"
    | "runKey"
    | "revision"
    | "snapshot"
    | "artifacts"
  > & { createdBy: string },
) {
  const [job] = await db
    .insert(factoryJobs)
    .values({ ...input, publicId: generateUID() })
    .onConflictDoUpdate({
      target: [
        factoryJobs.workspaceId,
        factoryJobs.repository,
        factoryJobs.runKey,
      ],
      set: {
        revision: input.revision,
        snapshot: input.snapshot,
        artifacts: input.artifacts,
        updatedAt: sql`CASE WHEN ${factoryJobs.revision} < ${input.revision} THEN now() ELSE ${factoryJobs.updatedAt} END`,
      },
      // Retries are idempotent; stale revisions and other publishers cannot overwrite a run.
      setWhere: and(
        isNull(factoryJobs.deletedAt),
        eq(factoryJobs.createdBy, input.createdBy),
        or(
          lt(factoryJobs.revision, input.revision),
          and(
            eq(factoryJobs.revision, input.revision),
            eq(factoryJobs.snapshot, input.snapshot),
            eq(factoryJobs.artifacts, input.artifacts),
          ),
        ),
      ),
    })
    .returning({
      publicId: factoryJobs.publicId,
      revision: factoryJobs.revision,
    });
  return job;
}

// The newest live card the GitHub sync linked to a job's issue.
const linkedCard = (
  db: dbClient,
  column: typeof cards.publicId | typeof boards.publicId | typeof lists.name,
) =>
  sql<string | null>`(${db
    .select({ value: column })
    .from(cards)
    .innerJoin(lists, eq(lists.id, cards.listId))
    .innerJoin(boards, eq(boards.id, lists.boardId))
    .where(
      and(
        eq(boards.workspaceId, factoryJobs.workspaceId),
        eq(boards.type, "regular"),
        isNull(cards.deletedAt),
        isNull(lists.deletedAt),
        isNull(boards.deletedAt),
        sql`${cards.githubRepository} = lower(${factoryJobs.repository})`,
        sql`${cards.githubIssueNumber} = (${factoryJobs.snapshot}->>'issueNumber')::integer`,
      ),
    )
    .orderBy(desc(cards.id))
    .limit(1)})`;

export const list = (
  db: dbClient,
  workspaceId: number,
  page: number,
  includeClosed = false,
) =>
  db
    .select({
      ...summaryColumns,
      boardPublicId: linkedCard(db, boards.publicId),
      cardPublicId: linkedCard(db, cards.publicId),
    })
    .from(factoryJobs)
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        isNull(factoryJobs.deletedAt),
        // GitHub sync moves linked cards to Closed; retain reports for history.
        includeClosed
          ? undefined
          : sql`coalesce(${linkedCard(db, lists.name)}, '') <> 'Closed'`,
      ),
    )
    .orderBy(desc(factoryJobs.updatedAt), desc(factoryJobs.publicId))
    .limit(21)
    .offset(page * 20);

export async function get(db: dbClient, workspaceId: number, publicId: string) {
  const [job] = await db
    .select({ ...summaryColumns, artifacts: factoryJobs.artifacts })
    .from(factoryJobs)
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        eq(factoryJobs.publicId, publicId),
        isNull(factoryJobs.deletedAt),
      ),
    );
  return job;
}

export async function cardIssueContext(db: dbClient, publicId: string) {
  const [card] = await db
    .select({
      githubRepository: cards.githubRepository,
      githubIssueNumber: cards.githubIssueNumber,
      workspaceId: boards.workspaceId,
    })
    .from(cards)
    .innerJoin(lists, eq(cards.listId, lists.id))
    .innerJoin(boards, eq(lists.boardId, boards.id))
    .where(
      and(
        eq(cards.publicId, publicId),
        isNull(cards.deletedAt),
        isNull(lists.deletedAt),
        isNull(boards.deletedAt),
      ),
    );
  return card;
}

const issueRepository = sql<string>`lower(${factoryJobs.repository})`;
const issueNumberText = sql<string>`${factoryJobs.snapshot}->>'issueNumber'`;

export const prNumbersByIssue = (db: dbClient, workspaceId: number) =>
  db
    .selectDistinctOn([issueRepository, issueNumberText], {
      repository: issueRepository,
      issueNumber: issueNumberText,
      prNumber: sql<number | null>`${factoryJobs.snapshot}->'prNumber'`,
    })
    .from(factoryJobs)
    .innerJoin(workspaces, eq(factoryJobs.workspaceId, workspaces.id))
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        isNull(factoryJobs.deletedAt),
        isNull(workspaces.deletedAt),
        isNotNull(issueNumberText),
      ),
    )
    .orderBy(issueRepository, issueNumberText, desc(factoryJobs.id));

export async function byIssue(
  db: dbClient,
  workspaceId: number,
  repository: string,
  issueNumber: number,
) {
  const [job] = await db
    .select(summaryColumns)
    .from(factoryJobs)
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        eq(issueRepository, repository.toLowerCase()),
        eq(issueNumberText, String(issueNumber)),
        isNull(factoryJobs.deletedAt),
      ),
    )
    .orderBy(desc(factoryJobs.id))
    .limit(1);
  return job ?? null;
}

export async function queueRestart(
  db: dbClient,
  workspaceId: number,
  publicId: string,
  revision: number,
  restart: NonNullable<typeof factoryJobs.$inferInsert.restart>,
) {
  const rows = await db
    .update(factoryJobs)
    .set({ restart })
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        eq(factoryJobs.publicId, publicId),
        eq(factoryJobs.revision, revision),
        isNull(factoryJobs.deletedAt),
        sql`(${factoryJobs.restart} IS NULL OR ${factoryJobs.restart}->>'status' IN ('finished', 'failed'))`,
        sql`${factoryJobs.snapshot}->>'stage' IN ('needs_info', 'needs_human', 'failed', 'waiting')`,
      ),
    )
    .returning({ publicId: factoryJobs.publicId });
  return rows.length === 1;
}
export const restartQueue = (db: dbClient, workspaceId: number) =>
  db
    .select(summaryColumns)
    .from(factoryJobs)
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        isNull(factoryJobs.deletedAt),
        sql`${factoryJobs.restart}->>'status' = 'queued'`,
      ),
    );
export async function updateRestart(
  db: dbClient,
  workspaceId: number,
  publicId: string,
  requestId: string,
  status: "running" | "finished" | "failed",
) {
  const rows = await db
    .update(factoryJobs)
    .set({
      restart: sql`jsonb_set(${factoryJobs.restart}, '{status}', to_jsonb(${status}::text))`,
    })
    .where(
      and(
        eq(factoryJobs.workspaceId, workspaceId),
        eq(factoryJobs.publicId, publicId),
        isNull(factoryJobs.deletedAt),
        sql`${factoryJobs.restart}->>'requestId' = ${requestId}`,
        sql`${factoryJobs.restart}->>'status' = ${status === "running" ? "queued" : "running"}`,
      ),
    )
    .returning({ publicId: factoryJobs.publicId });
  return rows.length === 1;
}
