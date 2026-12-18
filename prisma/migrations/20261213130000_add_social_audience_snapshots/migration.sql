CREATE TABLE `SocialAudienceSnapshot` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `platform` VARCHAR(32) NOT NULL,
  `observedOn` DATE NOT NULL,
  `followers` INTEGER NOT NULL,
  `recordedBy` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `SocialAudienceSnapshot_platform_observedOn_key` (`platform`, `observedOn`),
  INDEX `SocialAudienceSnapshot_observedOn_idx` (`observedOn`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
