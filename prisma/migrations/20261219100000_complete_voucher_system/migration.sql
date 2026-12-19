ALTER TABLE `PharmacyRequest`
    ADD COLUMN `pharmacyUserId` INTEGER NULL,
    ADD INDEX `PharmacyRequest_pharmacyUserId_idx`(`pharmacyUserId`);

ALTER TABLE `VoucherLedger`
    ADD COLUMN `redemptionId` INTEGER NULL,
    ADD COLUMN `relatedEntryId` INTEGER NULL,
    ADD COLUMN `actorId` INTEGER NULL,
    ADD COLUMN `note` VARCHAR(500) NULL,
    ADD INDEX `VoucherLedger_entryType_createdAt_idx`(`entryType`, `createdAt`),
    ADD INDEX `VoucherLedger_relatedEntryId_idx`(`relatedEntryId`),
    ADD INDEX `VoucherLedger_redemptionId_idx`(`redemptionId`);

CREATE TABLE `VoucherSetting` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `registrationRewardEnabled` BOOLEAN NOT NULL DEFAULT true,
    `registrationRewardKobo` INTEGER NOT NULL DEFAULT 200000,
    `registrationRequiresApproval` BOOLEAN NOT NULL DEFAULT false,
    `manualLoadingEnabled` BOOLEAN NOT NULL DEFAULT false,
    `pendingCountsTowardCapacity` BOOLEAN NOT NULL DEFAULT true,
    `updatedBy` INTEGER NULL,
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VoucherRegistrationClaim` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'approved',
    `rewardKobo` INTEGER NOT NULL DEFAULT 200000,
    `reviewedBy` INTEGER NULL,
    `reviewedAt` DATETIME(3) NULL,
    `rejectReason` VARCHAR(500) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `VoucherRegistrationClaim_userId_key`(`userId`),
    INDEX `VoucherRegistrationClaim_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PharmacyInvitation` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `code` VARCHAR(32) NOT NULL,
    `benfekId` INTEGER NOT NULL,
    `pharmacyUserId` INTEGER NULL,
    `pharmacyName` VARCHAR(191) NOT NULL,
    `pharmacyPhone` VARCHAR(64) NULL,
    `pharmacyEmail` VARCHAR(191) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
    `linkedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `PharmacyInvitation_code_key`(`code`),
    INDEX `PharmacyInvitation_benfekId_status_idx`(`benfekId`, `status`),
    INDEX `PharmacyInvitation_pharmacyUserId_status_idx`(`pharmacyUserId`, `status`),
    INDEX `PharmacyInvitation_pharmacyPhone_idx`(`pharmacyPhone`),
    INDEX `PharmacyInvitation_pharmacyEmail_idx`(`pharmacyEmail`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VoucherRedemption` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `code` VARCHAR(32) NOT NULL,
    `benfekId` INTEGER NOT NULL,
    `pharmacyUserId` INTEGER NOT NULL,
    `orderId` INTEGER NULL,
    `supplementId` INTEGER NULL,
    `medicationName` VARCHAR(191) NOT NULL,
    `itemCategory` VARCHAR(64) NOT NULL,
    `quantity` INTEGER NOT NULL DEFAULT 1,
    `totalAmountKobo` INTEGER NOT NULL,
    `voucherAmountKobo` INTEGER NOT NULL,
    `remainingPaymentKobo` INTEGER NOT NULL,
    `remainingPaymentStatus` VARCHAR(32) NOT NULL DEFAULT 'not_required',
    `remainingPaymentMethod` VARCHAR(32) NULL,
    `remainingPaymentRef` VARCHAR(128) NULL,
    `remainingPaymentConfirmedBy` INTEGER NULL,
    `remainingPaymentConfirmedAt` DATETIME(3) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'pending_payment',
    `settlementStatus` VARCHAR(32) NOT NULL DEFAULT 'unsettled',
    `settledAt` DATETIME(3) NULL,
    `settledBy` INTEGER NULL,
    `settlementRef` VARCHAR(128) NULL,
    `idempotencyKey` VARCHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `VoucherRedemption_code_key`(`code`),
    UNIQUE INDEX `VoucherRedemption_idempotencyKey_key`(`idempotencyKey`),
    INDEX `VoucherRedemption_benfekId_createdAt_idx`(`benfekId`, `createdAt`),
    INDEX `VoucherRedemption_pharmacyUserId_status_createdAt_idx`(`pharmacyUserId`, `status`, `createdAt`),
    INDEX `VoucherRedemption_status_settlementStatus_createdAt_idx`(`status`, `settlementStatus`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VoucherPushSubscription` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `channel` VARCHAR(32) NOT NULL DEFAULT 'web_push',
    `endpoint` VARCHAR(500) NOT NULL,
    `p256dh` VARCHAR(255) NULL,
    `auth` VARCHAR(255) NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `VoucherPushSubscription_endpoint_key`(`endpoint`),
    INDEX `VoucherPushSubscription_userId_enabled_idx`(`userId`, `enabled`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `PharmacyRequest` ADD CONSTRAINT `PharmacyRequest_pharmacyUserId_fkey` FOREIGN KEY (`pharmacyUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `VoucherLedger` ADD CONSTRAINT `VoucherLedger_redemptionId_fkey` FOREIGN KEY (`redemptionId`) REFERENCES `VoucherRedemption`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VoucherRegistrationClaim` ADD CONSTRAINT `VoucherRegistrationClaim_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PharmacyInvitation` ADD CONSTRAINT `PharmacyInvitation_benfekId_fkey` FOREIGN KEY (`benfekId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PharmacyInvitation` ADD CONSTRAINT `PharmacyInvitation_pharmacyUserId_fkey` FOREIGN KEY (`pharmacyUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `VoucherRedemption` ADD CONSTRAINT `VoucherRedemption_benfekId_fkey` FOREIGN KEY (`benfekId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VoucherRedemption` ADD CONSTRAINT `VoucherRedemption_pharmacyUserId_fkey` FOREIGN KEY (`pharmacyUserId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VoucherRedemption` ADD CONSTRAINT `VoucherRedemption_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `VoucherRedemption` ADD CONSTRAINT `VoucherRedemption_supplementId_fkey` FOREIGN KEY (`supplementId`) REFERENCES `Supplement`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `VoucherPushSubscription` ADD CONSTRAINT `VoucherPushSubscription_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
