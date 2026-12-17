/**
 * Social Service Database Schema
 *
 * Documents the PostgreSQL schema isolated under the `social` schema for the
 * social service microservice (`friends`, `friend_requests`, `leaderboard_entries`,
 * and `multiplayer_rooms`).
 */

export const SOCIAL_SCHEMA_NAME = "social" as const;

export const FRIEND_REQUEST_STATUSES = ["pending", "accepted", "declined"] as const;
export type FriendRequestStatus = (typeof FRIEND_REQUEST_STATUSES)[number];

export const MULTIPLAYER_ROOM_STATUSES = [
  "waiting",
  "in_progress",
  "completed",
  "cancelled",
] as const;
export type MultiplayerRoomStatus = (typeof MULTIPLAYER_ROOM_STATUSES)[number];

export interface SocialTableDefinition {
  readonly description: string;
  readonly columns: Readonly<Record<string, string>>;
  readonly indexes: readonly string[];
  readonly constraints?: readonly string[];
}

export interface SocialRelationshipDefinition {
  readonly description: string;
  readonly cardinality: string;
}

export interface SocialDbSchema {
  readonly schema: typeof SOCIAL_SCHEMA_NAME;
  readonly tables: {
    readonly friends: SocialTableDefinition;
    readonly friend_requests: SocialTableDefinition;
    readonly leaderboard_entries: SocialTableDefinition;
    readonly multiplayer_rooms: SocialTableDefinition;
  };
  readonly relationships: Readonly<Record<string, SocialRelationshipDefinition>>;
}

export const SOCIAL_DB_SCHEMA = {
  schema: SOCIAL_SCHEMA_NAME,

  tables: {
    friends: {
      description:
        "Bidirectional friend relationships between users (typically stored as reciprocal or canonical pairs)",
      columns: {
        id: "UUID PRIMARY KEY DEFAULT gen_random_uuid()",
        userId: "UUID NOT NULL - owner of the friend entry",
        friendId: "UUID NOT NULL - target friend user ID",
        nickname: "VARCHAR(64) NULL - optional custom nickname for the friend",
        isBlocked: "BOOLEAN NOT NULL DEFAULT false - indicates if the friend is blocked",
        createdAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when friendship was established",
      },
      indexes: ["userId", "userId + friendId", "friendId"],
      constraints: [
        "UNIQUE (userId, friendId)",
        "CHECK (userId <> friendId)",
      ],
    },

    friend_requests: {
      description:
        "Directed friend requests that transition through pending, accepted, or declined states",
      columns: {
        id: "UUID PRIMARY KEY DEFAULT gen_random_uuid()",
        requesterId: "UUID NOT NULL - user sending the friend request",
        recipientId: "UUID NOT NULL - user receiving the friend request",
        status: "social.friend_request_status NOT NULL DEFAULT 'pending' ('pending' | 'accepted' | 'declined')",
        createdAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when request was created",
        updatedAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when request status was updated",
      },
      indexes: ["requesterId + recipientId", "recipientId", "status"],
      constraints: [
        "UNIQUE (requesterId, recipientId)",
        "CHECK (requesterId <> recipientId)",
      ],
    },

    leaderboard_entries: {
      description: "Player rankings, win/loss tallies, and scores partitioned by season",
      columns: {
        id: "UUID PRIMARY KEY DEFAULT gen_random_uuid()",
        userId: "UUID NOT NULL - player user ID",
        seasonId: "VARCHAR(64) NOT NULL DEFAULT 'current' - season identifier",
        score: "BIGINT NOT NULL DEFAULT 0 - player score in the season",
        rank: "INTEGER NOT NULL - current rank in the season",
        wins: "INTEGER NOT NULL DEFAULT 0 - number of wins in the season",
        losses: "INTEGER NOT NULL DEFAULT 0 - number of losses in the season",
        displayName: "VARCHAR(80) NULL - optional custom display name for the season",
        createdAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when entry was created",
        updatedAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when entry was last updated",
      },
      indexes: ["seasonId + rank", "userId", "seasonId + score"],
      constraints: [
        "UNIQUE (seasonId, userId)",
        "CHECK (wins >= 0 AND losses >= 0)",
      ],
    },

    multiplayer_rooms: {
      description: "Multiplayer game session rooms, membership, and configuration state",
      columns: {
        id: "UUID PRIMARY KEY DEFAULT gen_random_uuid()",
        ownerId: "UUID NOT NULL - user who created and owns the room",
        name: "VARCHAR(120) NOT NULL - room display name",
        description: "TEXT NULL - optional room description",
        status:
          "social.multiplayer_room_status NOT NULL DEFAULT 'waiting' ('waiting' | 'in_progress' | 'completed' | 'cancelled')",
        participants: "UUID[] NOT NULL DEFAULT '{}' - ordered list of participant user IDs",
        maxPlayers: "INTEGER NOT NULL - maximum number of players allowed in the room",
        isPrivate: "BOOLEAN NOT NULL DEFAULT false - whether the room requires private access",
        password: "VARCHAR(255) NULL - hashed password or access code for private rooms",
        puzzleId: "UUID NULL - optional associated puzzle identifier",
        metadata: "JSONB NOT NULL DEFAULT '{}' - custom room configuration and session metadata",
        createdAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when room was created",
        updatedAt: "TIMESTAMPTZ NOT NULL DEFAULT now() - timestamp when room was last updated",
      },
      indexes: ["ownerId", "status", "puzzleId"],
      constraints: [
        "CHECK (maxPlayers >= 2)",
        "CHECK (cardinality(participants) <= maxPlayers)",
      ],
    },
  },

  relationships: {
    friends: {
      description:
        "Bidirectional friendship between two users via userId and friendId pairs",
      cardinality: "Many-to-many (self-referential user pairs)",
    },
    friend_requests: {
      description:
        "Directed request from requesterId to recipientId; accepting establishes a friendship",
      cardinality: "Many-to-one per directed pair (unique per requesterId + recipientId)",
    },
    leaderboard_entries: {
      description: "Single ranking record per user within each season",
      cardinality: "One-to-one per (userId, seasonId)",
    },
    multiplayer_rooms: {
      description:
        "Single room owner with multiple room participants stored in participants",
      cardinality: "One-to-many (ownerId to room; ownerId to participants)",
    },
  },
} as const satisfies SocialDbSchema;