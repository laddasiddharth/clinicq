-- CreateEnum
CREATE TYPE "NotifyChannel" AS ENUM ('TELEGRAM');

-- AlterTable
ALTER TABLE "tokens" ADD COLUMN     "notify_address" TEXT,
ADD COLUMN     "notify_channel" "NotifyChannel";
