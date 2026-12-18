CREATE TABLE `VoucherTask` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `platform` VARCHAR(32) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `destinationUrl` TEXT NOT NULL,
    `rewardKobo` INTEGER NOT NULL DEFAULT 100000,
    `endsAt` DATETIME(3) NOT NULL,
    `participantLimit` INTEGER NOT NULL,
    `isOpen` BOOLEAN NOT NULL DEFAULT true,
    `createdBy` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    INDEX `VoucherTask_isOpen_endsAt_idx`(`isOpen`, `endsAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VoucherSubmission` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `taskId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `activeSlot` INTEGER NULL DEFAULT 1,
    `status` VARCHAR(32) NOT NULL DEFAULT 'opened',
    `handle` VARCHAR(100) NULL,
    `rewardKobo` INTEGER NOT NULL,
    `submitKey` VARCHAR(64) NULL,
    `linkOpenedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `confirmedAt` DATETIME(3) NULL,
    `reviewedBy` INTEGER NULL,
    `reviewedAt` DATETIME(3) NULL,
    `rejectReason` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `VoucherSubmission_submitKey_key`(`submitKey`),
    INDEX `VoucherSubmission_taskId_status_idx`(`taskId`, `status`),
    INDEX `VoucherSubmission_userId_createdAt_idx`(`userId`, `createdAt`),
    UNIQUE INDEX `VoucherSubmission_taskId_userId_activeSlot_key`(`taskId`, `userId`, `activeSlot`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VoucherLedger` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `submissionId` INTEGER NULL,
    `eventKey` VARCHAR(191) NOT NULL,
    `entryType` VARCHAR(32) NOT NULL,
    `status` VARCHAR(32) NOT NULL,
    `amountKobo` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `VoucherLedger_eventKey_key`(`eventKey`),
    INDEX `VoucherLedger_userId_status_createdAt_idx`(`userId`, `status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `VoucherSubmission` ADD CONSTRAINT `VoucherSubmission_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `VoucherTask`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VoucherSubmission` ADD CONSTRAINT `VoucherSubmission_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VoucherLedger` ADD CONSTRAINT `VoucherLedger_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VoucherLedger` ADD CONSTRAINT `VoucherLedger_submissionId_fkey` FOREIGN KEY (`submissionId`) REFERENCES `VoucherSubmission`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
