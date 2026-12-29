import { PrismaClient, Prisma } from '@prisma/client';
import { injectable, inject } from 'inversify';
import { notExpiredWhere } from '../utilities/product-availability.utility';

type SupplementWithUser = Prisma.SupplementGetPayload<{
  include: {
    user: {
      select: {
        id: true;
        firstName: true;
        lastName: true;
        email: true;
        role: true;
      };
    };
  };
}>;

type BenfekGallerySupplement = Prisma.SupplementGetPayload<{
  include: {
    user: {
      select: {
        id: true;
        firstName: true;
        lastName: true;
        email: true;
        role: true;
        showPricesToBenfeks: true;
      };
    };
  };
}>;

@injectable()
export class SupplementRepository {
  constructor(@inject('PrismaClient') private prisma: PrismaClient) {}

  async findBenfekGallery(
    benfekId: number,
    skip: number,
    take: number,
    query?: string,
  ): Promise<{ items: BenfekGallerySupplement[]; total: number }> {
    const [benfek, referral] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: benfekId },
        select: {
          preferredPharmacyName: true,
          preferredPharmacyPhone: true,
        },
      }),
      this.prisma.quizCode.findFirst({
        where: { usedBy: benfekId, isUsed: true },
        orderBy: [{ usedAt: 'desc' }, { updatedAt: 'desc' }],
        select: { createdBy: true },
      }),
    ]);

    const ownerIds = new Set<number>();
    if (referral?.createdBy) ownerIds.add(referral.createdBy);

    const pharmacyName = benfek?.preferredPharmacyName?.trim();
    const pharmacyPhone = benfek?.preferredPharmacyPhone?.trim();

    if (pharmacyName || pharmacyPhone) {
      const pharmacyIdentity: Prisma.UserWhereInput[] = [];
      if (pharmacyName) {
        pharmacyIdentity.push(
          { businessName: { equals: pharmacyName } },
          { currentPlaceOfWork: { equals: pharmacyName } },
        );
      }
      if (pharmacyPhone) {
        pharmacyIdentity.push(
          { phone: pharmacyPhone },
          { whatsappNumber: { equals: pharmacyPhone } },
          { contact: { equals: pharmacyPhone } },
        );
      }

      const pharmacies = await this.prisma.user.findMany({
        where: {
          role: { in: ['pharmacy', 'principal'] },
          OR: pharmacyIdentity,
        },
        select: { id: true },
      });
      pharmacies.forEach((pharmacy) => ownerIds.add(pharmacy.id));
    }

    const visibility: Prisma.SupplementWhereInput[] = Array.from(ownerIds).map((userId) => ({ userId }));

    // Researcher uploads are the default HLS Gallery when no pharmacy is selected.
    if (!pharmacyName && !pharmacyPhone) {
      visibility.push({ user: { is: { role: 'researcher' } } });
    }

    if (visibility.length === 0) return { items: [], total: 0 };

    const where: Prisma.SupplementWhereInput = {
      OR: visibility,
      price: { gt: 0 },
      stock: { gt: 0 },
      NOT: { status: 'inactive' },
      AND: [notExpiredWhere()],
      ...(query ? { name: { contains: query } } : {}),
    };

    const include = {
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          role: true,
          showPricesToBenfeks: true,
        },
      },
    } satisfies Prisma.SupplementInclude;

    const orderBy: Prisma.SupplementOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];
    if (referral?.createdBy) {
      const principalWhere: Prisma.SupplementWhereInput = { AND: [where, { userId: referral.createdBy }] };
      const otherWhere: Prisma.SupplementWhereInput = { AND: [where, { userId: { not: referral.createdBy } }] };
      const [principalTotal, total] = await Promise.all([
        this.prisma.supplement.count({ where: principalWhere }),
        this.prisma.supplement.count({ where }),
      ]);
      // Page across the two groups, not just the current page's results.
      const principalTake = Math.min(take, Math.max(0, principalTotal - skip));
      const otherTake = Math.min(take - principalTake, Math.max(0, total - Math.max(skip, principalTotal)));
      const [principalItems, otherItems] = await Promise.all([
        principalTake > 0 ? this.prisma.supplement.findMany({
          where: principalWhere, skip, take: principalTake, include, orderBy,
        }) : Promise.resolve([]),
        otherTake > 0 ? this.prisma.supplement.findMany({
          where: otherWhere, skip: Math.max(0, skip - principalTotal), take: otherTake, include, orderBy,
        }) : Promise.resolve([]),
      ]);
      return { items: [...principalItems, ...otherItems], total };
    }

    const [items, total] = await Promise.all([
      this.prisma.supplement.findMany({
        where,
        skip,
        take,
        include,
        orderBy,
      }),
      this.prisma.supplement.count({ where }),
    ]);

    return { items, total };
  }
  
  async findAll(
    skip?: number,
    take?: number,
    userId?: number,
    userRole?: string,
    forSale?: boolean,
  ): Promise<{ items: SupplementWithUser[]; total: number }> {
    const where: Prisma.SupplementWhereInput = {
      ...(userId ? { userId } : {}),
      ...(userRole ? { user: { is: { role: userRole as any } } } : {}),
      ...(forSale ? { price: { gt: 0 }, ...notExpiredWhere() } : {}),
    };
    
    const [supplements, total] = await Promise.all([
      this.prisma.supplement.findMany({
        where,
        skip: skip || 0,
        take: take || 50,
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              role: true
            }
          }
        },
        orderBy: {
          createdAt: 'desc'
        }
      }),
      this.prisma.supplement.count({ where })
    ]);

    return {
      items: supplements,
      total
    };
  }

  async findHlsGallery(skip?: number, take?: number): Promise<{ items: SupplementWithUser[]; total: number }> {
    const where: Prisma.SupplementWhereInput = {
      user: {
        is: {
          role: {
            not: 'wholesaler' as any,
          },
        },
      },
    };

    const [supplements, total] = await Promise.all([
      this.prisma.supplement.findMany({
        where,
        skip: skip || 0,
        take: take || 100,
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              role: true
            }
          }
        },
        orderBy: {
          createdAt: 'desc'
        }
      }),
      this.prisma.supplement.count({ where })
    ]);

    return {
      items: supplements,
      total
    };
  }

  async findById(id: number): Promise<SupplementWithUser | null> {
    return this.prisma.supplement.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      }
    });
  }

  async findByUserId(userId: number): Promise<SupplementWithUser[]> {
    return this.prisma.supplement.findMany({
      where: { userId },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });
  }

  async findImageSuggestions(query: string, limit: number) {
    return this.prisma.supplement.findMany({
      where: {
        name: { contains: query },
        imageUrl: { not: null },
      },
      select: {
        id: true,
        name: true,
        manufacturer: true,
        strength: true,
        category: true,
        imageUrl: true,
      },
      orderBy: { updatedAt: 'desc' },
      take: Math.min(limit * 3, 30),
    });
  }

  async findReusableImage(id: number) {
    return this.prisma.supplement.findUnique({
      where: { id },
      select: { id: true, imageUrl: true },
    });
  }

  async findOwnedProductByName(
    userId: number,
    name: string,
    manufacturer?: string | null,
  ): Promise<SupplementWithUser | null> {
    return this.prisma.supplement.findFirst({
      where: {
        userId,
        name,
        ...(manufacturer ? { manufacturer } : {}),
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      }
    });
  }

  async findByNameAndBrand(name: string, brand: string): Promise<SupplementWithUser[]> {
    return this.prisma.supplement.findMany({
      where: {
        AND: [
          { name: { contains: name } },
          { category: { contains: brand } },
          notExpiredWhere()
        ]
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });
  }

  async create(data: Prisma.SupplementUncheckedCreateInput): Promise<SupplementWithUser> {
    
    return this.prisma.supplement.create({
      data,
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      }
    });
  }

  async update(id: number, data: Prisma.SupplementUncheckedUpdateInput): Promise<SupplementWithUser> {
    return this.prisma.supplement.update({
      where: { id },
      data,
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      }
    });
  }

  async delete(id: number): Promise<void> {
    await this.prisma.supplement.delete({
      where: { id }
    });
  }
  async search(query: string, brand?: string): Promise<SupplementWithUser[]> {
    const where: any = {
      OR: [
        { name: { contains: query } },
        { description: { contains: query } }
      ]
    };
    where.AND = [notExpiredWhere(), ...(brand ? [{ category: { contains: brand } }] : [])];
    return this.prisma.supplement.findMany({
      where,
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });
  }

  async updateStock(id: number, quantity: number): Promise<SupplementWithUser> {
    return this.prisma.supplement.update({
      where: { id },
      data: {
        stock: {
          decrement: quantity
        }
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      }
    });
  }

  // Alias for updateStock - decrements stock by quantity
  async decrementStock(id: number, quantity: number): Promise<SupplementWithUser> {
    return this.updateStock(id, quantity);
  }

  // Increment stock (for returns/restocking)
  async incrementStock(id: number, quantity: number): Promise<SupplementWithUser> {
    return this.prisma.supplement.update({
      where: { id },
      data: {
        stock: {
          increment: quantity
        }
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: true
          }
        }
      }
    });
  }

  // Check if sufficient stock is available
  async hasStock(id: number, quantity: number): Promise<boolean> {
    const supplement = await this.prisma.supplement.findUnique({
      where: { id },
      select: { stock: true }
    });
    return supplement ? supplement.stock >= quantity : false;
  }

  async isInCart(id: number): Promise<boolean> {
    const cartItems = await this.prisma.cartItem.findMany({
      where: { supplementId: id }
    });
    return cartItems.length > 0;
  }
}
