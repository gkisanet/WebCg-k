-- One fenced editor publishes the latest draft. Saved documents remain independent.
CREATE TABLE v2_authoring.whiteboard_live (
 workspace_id text NOT NULL,
 board_id uuid NOT NULL,
 actor_id text NOT NULL,
 editor_id uuid NOT NULL,
 generation uuid NOT NULL,
 sequence bigint NOT NULL CHECK(sequence>0),
 content jsonb NOT NULL,
 request_hash text NOT NULL,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,board_id),
 FOREIGN KEY(workspace_id,board_id) REFERENCES v2_authoring.whiteboards(workspace_id,id)
);
