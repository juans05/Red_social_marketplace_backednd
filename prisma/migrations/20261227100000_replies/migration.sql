ALTER TABLE "video_comments" ADD COLUMN "parentId" TEXT, ADD COLUMN "replyTo" TEXT;
CREATE INDEX "video_comments_parentId_idx" ON "video_comments"("parentId");
ALTER TABLE "video_comments" ADD CONSTRAINT "video_comments_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "video_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "chat_messages" ADD COLUMN "replyToId" TEXT;
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "chat_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
