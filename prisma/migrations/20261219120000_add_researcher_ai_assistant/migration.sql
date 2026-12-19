ALTER TABLE `ResearcherPack`
    ADD COLUMN `approvalStatus` VARCHAR(32) NOT NULL DEFAULT 'draft',
    ADD COLUMN `approvedById` INTEGER NULL,
    ADD COLUMN `approvedAt` DATETIME(3) NULL,
    ADD COLUMN `approvalNotes` TEXT NULL,
    ADD COLUMN `approvalSnapshotHash` VARCHAR(64) NULL,
    ADD COLUMN `dispatchedById` INTEGER NULL,
    ADD COLUMN `dispatchedAt` DATETIME(3) NULL,
    ADD COLUMN `aiDraftSessionId` INTEGER NULL,
    ADD COLUMN `budgetMinKobo` INTEGER NULL,
    ADD COLUMN `budgetMaxKobo` INTEGER NULL,
    ADD COLUMN `computedTotalKobo` INTEGER NULL,
    ADD COLUMN `budgetOverrideReason` TEXT NULL,
    ADD INDEX `ResearcherPack_approvalStatus_idx`(`approvalStatus`);

ALTER TABLE `ResearcherPackItem`
    ADD COLUMN `doseAmount` VARCHAR(100) NULL,
    ADD COLUMN `doseFrequency` VARCHAR(100) NULL,
    ADD COLUMN `doseTiming` VARCHAR(120) NULL,
    ADD COLUMN `durationDays` INTEGER NULL,
    ADD COLUMN `dosingNotes` TEXT NULL,
    ADD COLUMN `clinicalEvidenceRefs` JSON NULL;

CREATE TABLE `PharmacistCredential` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `licenseNumber` VARCHAR(128) NOT NULL,
    `issuingBody` VARCHAR(128) NOT NULL DEFAULT 'PCN',
    `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
    `verifiedBy` INTEGER NULL,
    `verifiedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,
    `notes` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `PharmacistCredential_userId_key`(`userId`),
    INDEX `PharmacistCredential_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `SupplementClinicalProfile` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `supplementId` INTEGER NOT NULL,
    `servingSize` VARCHAR(120) NULL,
    `packSize` INTEGER NULL,
    `dosageForm` VARCHAR(80) NULL,
    `activeIngredients` JSON NULL,
    `allergens` JSON NULL,
    `warnings` JSON NULL,
    `contraindications` JSON NULL,
    `targetTags` JSON NULL,
    `labelSource` VARCHAR(191) NULL,
    `verifiedStatus` VARCHAR(32) NOT NULL DEFAULT 'unverified',
    `verifiedBy` INTEGER NULL,
    `verifiedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `SupplementClinicalProfile_supplementId_key`(`supplementId`),
    INDEX `SupplementClinicalProfile_verifiedStatus_idx`(`verifiedStatus`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ResearcherAiSession` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `quizCode` VARCHAR(64) NOT NULL,
    `createdById` INTEGER NOT NULL,
    `idempotencyKey` VARCHAR(64) NOT NULL,
    `provider` VARCHAR(64) NOT NULL,
    `modelName` VARCHAR(120) NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'draft',
    `piiStrippedInput` JSON NOT NULL,
    `missingInfoQuestions` JSON NOT NULL,
    `safetyFlags` JSON NOT NULL,
    `draftPacks` JSON NOT NULL,
    `outsideGallerySuggestions` JSON NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `approvedById` INTEGER NULL,
    `approvedAt` DATETIME(3) NULL,
    `approvalNotes` TEXT NULL,
    `approvalSnapshotHash` VARCHAR(64) NULL,
    `dispatchedById` INTEGER NULL,
    `dispatchedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `ResearcherAiSession_idempotencyKey_key`(`idempotencyKey`),
    INDEX `ResearcherAiSession_quizCode_createdAt_idx`(`quizCode`, `createdAt`),
    INDEX `ResearcherAiSession_status_updatedAt_idx`(`status`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ResearcherAiAuditEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sessionId` INTEGER NOT NULL,
    `actorId` INTEGER NOT NULL,
    `action` VARCHAR(64) NOT NULL,
    `details` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `ResearcherAiAuditEvent_sessionId_createdAt_idx`(`sessionId`, `createdAt`),
    INDEX `ResearcherAiAuditEvent_actorId_createdAt_idx`(`actorId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `OutsideGalleryProductRequest` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sessionId` INTEGER NULL,
    `quizCode` VARCHAR(64) NOT NULL,
    `requestedById` INTEGER NOT NULL,
    `productName` VARCHAR(191) NOT NULL,
    `activeIngredient` VARCHAR(191) NOT NULL,
    `suggestedDose` VARCHAR(191) NULL,
    `rationale` TEXT NOT NULL,
    `estimatedPriceNaira` DOUBLE NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'pending_verification',
    `reviewedById` INTEGER NULL,
    `reviewedAt` DATETIME(3) NULL,
    `linkedSupplementId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX `OutsideGalleryProductRequest_quizCode_status_idx`(`quizCode`, `status`),
    INDEX `OutsideGalleryProductRequest_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `PharmacistCredential` ADD CONSTRAINT `PharmacistCredential_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `SupplementClinicalProfile` ADD CONSTRAINT `SupplementClinicalProfile_supplementId_fkey` FOREIGN KEY (`supplementId`) REFERENCES `Supplement`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ResearcherAiSession` ADD CONSTRAINT `ResearcherAiSession_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ResearcherAiSession` ADD CONSTRAINT `ResearcherAiSession_approvedById_fkey` FOREIGN KEY (`approvedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ResearcherAiAuditEvent` ADD CONSTRAINT `ResearcherAiAuditEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `ResearcherAiSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ResearcherAiAuditEvent` ADD CONSTRAINT `ResearcherAiAuditEvent_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OutsideGalleryProductRequest` ADD CONSTRAINT `OutsideGalleryProductRequest_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `ResearcherAiSession`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `OutsideGalleryProductRequest` ADD CONSTRAINT `OutsideGalleryProductRequest_requestedById_fkey` FOREIGN KEY (`requestedById`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
