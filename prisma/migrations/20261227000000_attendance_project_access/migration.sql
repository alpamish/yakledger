CREATE TABLE "UserProjectAccess" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "project" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'MANAGE',
    "grantedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserProjectAccess_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "UserProjectAccess_accessLevel_check" CHECK ("accessLevel" IN ('READ', 'MANAGE'))
);

CREATE UNIQUE INDEX "UserProjectAccess_userId_project_key"
    ON "UserProjectAccess"("userId", "project");
CREATE INDEX "UserProjectAccess_project_idx"
    ON "UserProjectAccess"("project");

ALTER TABLE "UserProjectAccess"
    ADD CONSTRAINT "UserProjectAccess_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserProjectAccess"
    ADD CONSTRAINT "UserProjectAccess_grantedById_fkey"
    FOREIGN KEY ("grantedById") REFERENCES "User"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
