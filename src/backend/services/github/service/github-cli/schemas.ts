import { z } from 'zod';

/**
 * Zod schemas for gh CLI JSON responses
 */
/**
 * Transform empty string to null for reviewDecision field.
 * The gh CLI returns "" (empty string) when a PR has no review decision,
 * as the Go backend serializes GraphQL null enum values as empty strings.
 */
const reviewDecisionSchema = z.preprocess(
  (val) => (val === '' ? null : val),
  z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable()
);

const authorSchema = z.object({
  login: z.string(),
});

export const prListItemSchema = z.object({
  number: z.number(),
  url: z.string(),
  createdAt: z.string(),
});

export const openPullRequestSchema = prListItemSchema.extend({
  headRefName: z.string(),
});

export const recentPullRequestsSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    url: z.string(),
    createdAt: z.iso.datetime({ precision: 0 }),
    headRef: z.string(),
    baseRef: z.string(),
    headRepo: z.string().nullable(),
    baseRepo: z.string().nullable(),
  })
);

export const openPullRequestsGraphQLSchema = z.object({
  data: z.object({
    repository: z
      .object({
        pullRequests: z.object({
          pageInfo: z.object({
            hasNextPage: z.boolean(),
            endCursor: z.string().nullable(),
          }),
          nodes: z.array(openPullRequestSchema),
        }),
      })
      .nullable(),
  }),
});

const fullPRCheckRunSchema = z.object({
  __typename: z.enum(['CheckRun', 'StatusContext']).optional(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  detailsUrl: z.string().optional(),
  workflowName: z.string().optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
});

const fullPRStatusContextSchema = z.object({
  __typename: z.enum(['CheckRun', 'StatusContext']).optional(),
  context: z.string(),
  state: z.string(),
  targetUrl: z.string().optional(),
  detailsUrl: z.string().optional(),
});

export const reviewItemSchema = z.object({
  id: z.string(),
  author: z.object({ login: z.string(), isUnknown: z.boolean().optional() }),
  state: z.string(),
  submittedAt: z.string().nullable(),
  body: z.string().optional(),
});

export const fullPRDetailsSchema = z.object({
  headRefOid: z.string().optional(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: authorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  isDraft: z.boolean(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  reviewDecision: reviewDecisionSchema,
  statusCheckRollup: z.array(z.union([fullPRCheckRunSchema, fullPRStatusContextSchema])).nullable(),
  comments: z.array(
    z
      .object({
        id: z.string(),
        author: z.object({ login: z.string() }),
        body: z.string(),
        createdAt: z.string(),
        updatedAt: z.string().nullish(),
        url: z.string(),
      })
      .passthrough()
  ),
  labels: z.array(
    z
      .object({
        name: z.string(),
        color: z.string(),
      })
      .passthrough()
  ),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  changedFiles: z.number().optional(),
  headRefName: z.string().optional(),
  baseRefName: z.string().optional(),
  mergeStateStatus: z
    .enum(['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE'])
    .optional(),
});

/** Mandatory monitoring metadata excludes optional review and conversation data. */
export const prStatusDetailsSchema = fullPRDetailsSchema.pick({
  number: true,
  title: true,
  url: true,
  updatedAt: true,
  isDraft: true,
  state: true,
  reviewDecision: true,
  statusCheckRollup: true,
  headRefOid: true,
  headRefName: true,
  baseRefName: true,
  mergeStateStatus: true,
});

/** Core facts plus conversation comments, read together while monitoring is on. */
export const prObservationDetailsSchema = prStatusDetailsSchema.extend({
  comments: fullPRDetailsSchema.shape.comments,
});

export const issueSchema = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  state: z.enum(['OPEN', 'CLOSED']),
  createdAt: z.string(),
  author: authorSchema,
});

/**
 * An issue as the issue lists show it: no body, which can be kilobytes per
 * issue, and no state, since every listed issue is open.
 */
export const issueListItemSchema = issueSchema.pick({
  number: true,
  title: true,
  url: true,
  createdAt: true,
  author: true,
});

/** A search match keeps its state, since an exact-number lookup can find a closed issue. */
export const issueSearchResultSchema = issueListItemSchema.extend({
  state: issueSchema.shape.state,
});

/** The `gh --json` fields each issue shape reads, so `gh` never prints a body it would drop. */
export const ISSUE_LIST_FIELDS = 'number,title,url,createdAt,author';
export const ISSUE_SEARCH_FIELDS = 'number,title,url,state,createdAt,author';

export const reviewRequestedPRGraphQLSchema = z.object({
  data: z.object({
    search: z.object({
      pageInfo: z.object({
        hasNextPage: z.boolean(),
        endCursor: z.string().nullable(),
      }),
      nodes: z.array(
        z.object({
          number: z.number(),
          title: z.string(),
          url: z.string(),
          isDraft: z.boolean(),
          createdAt: z.string(),
          author: z.object({ login: z.string() }).nullable(),
          repository: z.object({ nameWithOwner: z.string() }),
          reviewDecision: reviewDecisionSchema.optional(),
          additions: z.number().optional(),
          deletions: z.number().optional(),
          changedFiles: z.number().optional(),
        })
      ),
    }),
  }),
});

const reviewThreadCommentsConnectionSchema = z.object({
  pageInfo: z.object({
    hasNextPage: z.boolean(),
    endCursor: z.string().nullable(),
  }),
  nodes: z.array(
    z.object({
      fullDatabaseId: z.coerce.number().nullable(),
    })
  ),
});

export const resolvedReviewThreadsGraphQLSchema = z.object({
  data: z.object({
    repository: z
      .object({
        pullRequest: z
          .object({
            reviewThreads: z.object({
              pageInfo: z.object({
                hasNextPage: z.boolean(),
                endCursor: z.string().nullable(),
              }),
              nodes: z.array(
                z.object({
                  id: z.string(),
                  isResolved: z.boolean(),
                  comments: reviewThreadCommentsConnectionSchema,
                })
              ),
            }),
          })
          .nullable(),
      })
      .nullable(),
  }),
});

export const reviewThreadCommentsGraphQLSchema = z.object({
  data: z.object({
    // `node(id:)` is typed via an inline fragment, so a non-thread node
    // (or a deleted thread) comes back as an object without `comments`.
    node: z
      .object({
        comments: reviewThreadCommentsConnectionSchema.optional(),
      })
      .nullable(),
  }),
});

export type ReviewThreadCommentsConnection = z.infer<typeof reviewThreadCommentsConnectionSchema>;

export type ResolvedReviewThreadsPage = NonNullable<
  NonNullable<
    z.infer<typeof resolvedReviewThreadsGraphQLSchema>['data']['repository']
  >['pullRequest']
>['reviewThreads'];

export const reviewCommentSchema = z.object({
  id: z.number(),
  user: z
    .object({
      login: z.string(),
    })
    .nullable(),
  body: z.string(),
  path: z.string(),
  line: z.number().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string(),
});
