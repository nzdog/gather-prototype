-- CreateTable
CREATE TABLE "DeliveryCheckAlert" (
    "id" TEXT NOT NULL,
    "openSlot" TEXT,
    "firstFailedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastFailedAt" TIMESTAMP(3) NOT NULL,
    "failedChecks" INTEGER NOT NULL DEFAULT 0,
    "emailsAffected" INTEGER NOT NULL DEFAULT 0,
    "closedAt" TIMESTAMP(3),
    "emailedAt" TIMESTAMP(3),
    "emailError" TEXT,

    CONSTRAINT "DeliveryCheckAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryCheckAlert_openSlot_key" ON "DeliveryCheckAlert"("openSlot");
