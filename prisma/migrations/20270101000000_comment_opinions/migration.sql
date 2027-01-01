ALTER TABLE "video_comments" ADD COLUMN "topic" TEXT, ADD COLUMN "likeCount" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "video_comment_likes" (
  "userId" TEXT NOT NULL,
  "commentId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "video_comment_likes_pkey" PRIMARY KEY ("userId", "commentId")
);
CREATE INDEX "video_comment_likes_commentId_idx" ON "video_comment_likes"("commentId");
ALTER TABLE "video_comment_likes" ADD CONSTRAINT "video_comment_likes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "video_comment_likes" ADD CONSTRAINT "video_comment_likes_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "video_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
