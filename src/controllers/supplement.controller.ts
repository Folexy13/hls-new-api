import { injectable } from 'inversify';
import { Response } from 'express';
import { ZodError } from 'zod';
import { BaseController } from './base.controller';
import { SupplementService } from '../services/supplement.service';
import { ResponseUtil } from '../utilities/response.utility';
import { Container } from 'inversify';
import { AuthenticatedRequest } from '../types/auth.types';
import { CreateSupplementSchema, UpdateSupplementSchema, WholesalerPriceSchema, WholesalerUpdateSupplementSchema } from '../DTOs/supplement.dto';
import { PaginationUtil } from '../utilities/pagination.utility';
import { cloudinaryService } from '../utilities/cloudinary.utility';
import { isExpired } from '../utilities/product-availability.utility';

const MAX_ID = 2147483647; // Largest value the database id column holds

/** Reads a product id from the URL. Returns null unless it is a whole number the database could hold. */
const parseProductId = (value: unknown): number | null => {
  const id = /^\d+$/.test(String(value)) ? Number(value) : 0;
  return id > 0 && id <= MAX_ID ? id : null;
};

/** What shoppers may see: no supplier offers or contacts, and nothing about the owner beyond their role. */
const toPublicSupplement = ({ wholesalers: _wholesalers, user, ...supplement }: any) => ({
  ...supplement,
  user: user ? { id: user.id, role: user.role } : null,
});

/**
 * @swagger
 * components:
 *   securitySchemes:
 *     BearerAuth:
 *       type: http
 *       scheme: bearer
 *       bearerFormat: JWT
 *   schemas:
 *     Supplement:
 *       type: object
 *       properties:
 *         id:
 *           type: integer
 *         name:
 *           type: string
 *         description:
 *           type: string
 *         price:
 *           type: number
 *           format: float
 *         stock:
 *           type: integer
 *         userId:
 *           type: integer
 *         createdAt:
 *           type: string
 *           format: date-time
 *         updatedAt:
 *           type: string
 *           format: date-time
 *         image:
 *           type: string
 *           nullable: true
 *       required:
 *         - id
 *         - name
 *         - description
 *         - price
 *         - stock
 *         - userId
 *         - createdAt
 *         - updatedAt
 *     CreateSupplementRequest:
 *       type: object
 *       properties:
 *         name:
 *           type: string
 *           minLength: 3
 *         description:
 *           type: string
 *           minLength: 10
 *         price:
 *           type: number
 *           format: float
 *           minimum: 0
 *           exclusiveMinimum: true
 *         stock:
 *           type: integer
 *           minimum: 0
 *         image:
 *           type: string
 *           nullable: true
 *       required:
 *         - name
 *         - description
 *         - price
 *         - stock
 *     UpdateSupplementRequest:
 *       type: object
 *       properties:
 *         name:
 *           type: string
 *           minLength: 3
 *         description:
 *           type: string
 *           minLength: 10
 *         price:
 *           type: number
 *           format: float
 *           minimum: 0
 *           exclusiveMinimum: true
 *         stock:
 *           type: integer
 *           minimum: 0
 *         image:
 *           type: string
 *           nullable: true
 *     PaginationMeta:
 *       type: object
 *       properties:
 *         total:
 *           type: integer
 *         page:
 *           type: integer
 *         limit:
 *           type: integer
 *         totalPages:
 *           type: integer
 */

@injectable()
export class SupplementController extends BaseController {
  private supplementService: SupplementService;

  constructor(container: Container) {
    super(container);
    this.supplementService = container.get(SupplementService);
  }

  private ensurePrincipalRole(req: AuthenticatedRequest, res: Response): boolean {
    if (req.user.role !== 'principal') {
      ResponseUtil.error(res, 'Only principals can manage supplements', 403);
      return false;
    }
    return true;
  }

  private ensureWholesalerRole(req: AuthenticatedRequest, res: Response): boolean {
    if (req.user.role !== 'wholesaler') {
      ResponseUtil.error(res, 'Only wholesalers can access this resource', 403);
      return false;
    }
    return true;
  }

  private ensureBenfekRole(req: AuthenticatedRequest, res: Response): boolean {
    if (req.user.role !== 'benfek') {
      ResponseUtil.error(res, 'Only Benfeks can access this resource', 403);
      return false;
    }
    return true;
  }

  private ensureNotBenfek(req: AuthenticatedRequest, res: Response): boolean {
    if (req.user.role === 'benfek') {
      ResponseUtil.error(res, 'Benfeks are not allowed to access this resource', 403);
      return false;
    }
    return true;
  }

  /**
   * @swagger
   * /api/v2/supplements:
   *   get:
   *     tags: [Supplements]
   *     summary: Get all supplements with pagination
   *     parameters:
   *       - in: query
   *         name: page
   *         schema:
   *           type: integer
   *           minimum: 1
   *           default: 1
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *           minimum: 1
   *           maximum: 100
   *           default: 20
   *     responses:
   *       200:
   *         description: List of supplements retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 supplements:
   *                   type: array
   *                   items:
   *                     $ref: '#/components/schemas/Supplement'
   *                 meta:
   *                   $ref: '#/components/schemas/PaginationMeta'
   */
  async getSupplements(req: AuthenticatedRequest, res: Response) {
    try {
      const { page = 1, limit = 20 } = req.query;
      const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
      const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));

      // Filter by userId if principal
      const role = String(req.user.role || '').toLowerCase();
      const isPrincipal = role === 'principal';
      const filterUserId = isPrincipal ? req.user.id : undefined;

      const { supplements, total } = await this.supplementService.findAll(pageNum, limitNum, filterUserId);
      
      return ResponseUtil.success(res, { 
        supplements: ['principal', 'researcher', 'admin'].includes(role) ? supplements : supplements.map(toPublicSupplement),
        meta: PaginationUtil.getPaginationMetadata(total, pageNum, limitNum)
      });
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/{id}:
   *   get:
   *     tags: [Supplements]
   *     summary: Get supplement by ID
   *     parameters:
   *       - name: id
   *         in: path
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Supplement details retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 supplement:
   *                   $ref: '#/components/schemas/Supplement'
   *       404:
   *         description: Supplement not found
   */
  async getSupplementById(req: AuthenticatedRequest, res: Response) {
    try {
      const supplementId = parseProductId(req.params.id);
      if (supplementId === null) return ResponseUtil.error(res, 'Invalid supplement ID', 400);
      const supplement = await this.supplementService.findById(supplementId);
      
      if (!supplement || isExpired(supplement.expiryDate)) {
        return ResponseUtil.error(res, 'Supplement not found', 404);
      }

      return ResponseUtil.success(res, { supplement: toPublicSupplement(supplement) });
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/details:
   *   get:
   *     tags: [Supplements]
   *     summary: Get supplement details by name and brand
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - name: name
   *         in: query
   *         required: true
   *         schema:
   *           type: string
   *       - name: brand
   *         in: query
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Supplement details retrieved successfully
   *       400:
   *         description: Missing name or brand
   *       403:
   *         description: Forbidden - Benfeks cannot access this endpoint
   */
  async getSupplementByNameAndBrand(req: AuthenticatedRequest, res: Response) {
    try {
      const name = (req.query.name as string) || '';
      const brand = (req.query.brand as string) || '';
      if (!name || !brand) {
        return ResponseUtil.error(res, 'name and brand are required', 400);
      }

      const supplements = await this.supplementService.findByNameAndBrand(name, brand);
      return ResponseUtil.success(res, { supplements: supplements.map(toPublicSupplement) });
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/all:
   *   get:
   *     tags: [Supplements]
   *     summary: Get all supplements (non-benfek users)
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - in: query
   *         name: page
   *         schema:
   *           type: integer
   *           minimum: 1
   *           default: 1
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *           minimum: 1
   *           maximum: 100
   *           default: 10
   *     responses:
   *       200:
   *         description: List of supplements retrieved successfully
   *       403:
   *         description: Forbidden - Benfeks cannot access this endpoint
   */
  async getAllSupplementsForNonBenfek(req: AuthenticatedRequest, res: Response) {
    try {
      const { page = 1, limit = 20, role } = req.query;
      const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
      const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
      const roleFilter = typeof role === 'string' && role.toLowerCase() === 'researcher' ? 'researcher' : undefined;
      const { supplements, total } = await this.supplementService.findAll(
        pageNum,
        limitNum,
        undefined,
        roleFilter,
        true,
      );

      return ResponseUtil.success(res, {
        supplements: supplements.map(toPublicSupplement),
        meta: PaginationUtil.getPaginationMetadata(total, pageNum, limitNum)
      });
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  async getBenfekGallery(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensureBenfekRole(req, res)) return;

      const { page = 1, limit = 20, q } = req.query;
      const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
      const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 20));
      const query = typeof q === 'string' ? q.trim() : '';
      const { supplements, total } = await this.supplementService.findBenfekGallery(
        req.user.id,
        pageNum,
        limitNum,
        query || undefined,
      );

      const visibleSupplements = supplements.map((supplement: any) => {
        const priceHidden = supplement.user?.role === 'principal'
          && supplement.user?.showPricesToBenfeks === false;
        return {
          ...toPublicSupplement(supplement),
          price: priceHidden ? null : supplement.price,
          priceHidden,
        };
      });

      return ResponseUtil.success(res, {
        supplements: visibleSupplements,
        meta: PaginationUtil.getPaginationMetadata(total, pageNum, limitNum),
      });
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve Benfek gallery', 500, error);
    }
  }

  async getWholesalerGallery(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensureWholesalerRole(req, res)) return;

      const { page = 1, limit = 100 } = req.query;
      const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
      const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 100));
      const { supplements, total } = await this.supplementService.findHlsGallery(pageNum, limitNum);

      return ResponseUtil.success(res, {
        supplements,
        meta: PaginationUtil.getPaginationMetadata(total, pageNum, limitNum),
      }, 'Wholesaler gallery retrieved');
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve wholesaler gallery', 500, error);
    }
  }

  async saveWholesalerPrice(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensureWholesalerRole(req, res)) return;

      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return ResponseUtil.error(res, 'Invalid supplement ID', 400);
      }

      const data = WholesalerPriceSchema.parse(req.body);
      const supplement = await this.supplementService.saveWholesalerPrice(id, {
        id: req.user.id,
        email: req.user.email,
      }, data);

      return ResponseUtil.success(res, { supplement }, 'Wholesaler price saved');
    } catch (error: any) {
      const status = error?.statusCode || error?.status || 400;
      return ResponseUtil.error(res, error, status);
    }
  }

  async createWholesalerProduct(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensureWholesalerRole(req, res)) return;

      const data = CreateSupplementSchema.parse(req.body);
      const supplement = await this.supplementService.create(req.user.id, data);
      return ResponseUtil.success(res, { supplement }, 'Wholesaler product created successfully', 201);
    } catch (error) {
      return ResponseUtil.error(res, error, 400);
    }
  }

  async updateWholesalerProduct(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensureWholesalerRole(req, res)) return;

      const supplementId = Number(req.params.id);
      if (!Number.isFinite(supplementId) || supplementId <= 0) {
        return ResponseUtil.error(res, 'Invalid supplement ID', 400);
      }

      const data = WholesalerUpdateSupplementSchema.parse(req.body);
      const supplement = await this.supplementService.update(supplementId, req.user.id, data);
      return ResponseUtil.success(res, { supplement }, 'Wholesaler product updated successfully');
    } catch (error: any) {
      const status = error?.statusCode || error?.status || 400;
      return ResponseUtil.error(res, error, status);
    }
  }

  async deleteWholesalerProduct(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensureWholesalerRole(req, res)) return;

      const supplementId = Number(req.params.id);
      if (!Number.isFinite(supplementId) || supplementId <= 0) {
        return ResponseUtil.error(res, 'Invalid supplement ID', 400);
      }

      await this.supplementService.delete(supplementId, req.user.id);
      return ResponseUtil.success(res, null, 'Wholesaler product deleted successfully');
    } catch (error: any) {
      const status = error?.statusCode || error?.status || 400;
      return ResponseUtil.error(res, error, status);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/user:
   *   get:
   *     tags: [Supplements]
   *     summary: Get supplements by authenticated user
   *     security:
   *       - BearerAuth: []
   *     responses:
   *       200:
   *         description: List of user's supplements retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 supplements:
   *                   type: array
   *                   items:
   *                     $ref: '#/components/schemas/Supplement'
   */
  async getUserSupplements(req: AuthenticatedRequest, res: Response) {
    try {
      const role = String(req.user.role || '').toLowerCase();
      if (!['principal', 'wholesaler'].includes(role)) {
        return ResponseUtil.error(res, 'Only principals and wholesalers can access their products', 403);
      }
      const supplements = await this.supplementService.findByUserId(req.user.id);
      return ResponseUtil.success(res, { supplements });
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements:
   *   post:
   *     tags: [Supplements]
   *     summary: Create a new supplement
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             $ref: '#/components/schemas/CreateSupplementRequest'
   *     responses:
   *       201:
   *         description: Supplement created successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 supplement:
   *                   $ref: '#/components/schemas/Supplement'
   *       400:
   *         description: Invalid input data
   */
  async createSupplement(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensurePrincipalRole(req, res)) return;
      const data = CreateSupplementSchema.parse(req.body);
      const supplement = await this.supplementService.create(req.user.id, data);
      return ResponseUtil.success(res, { supplement }, 'Supplement created successfully', 201);
    } catch (error: any) {
      const status = error?.statusCode || error?.status || (error instanceof ZodError ? 400 : 500);
      return ResponseUtil.error(res, error, status);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/{id}:
   *   put:
   *     tags: [Supplements]
   *     summary: Update supplement by ID
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - name: id
   *         in: path
   *         required: true
 *         schema:
 *           type: integer
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateSupplementRequest'
 *     responses:
 *       200:
 *         description: Supplement updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 supplement:
 *                   $ref: '#/components/schemas/Supplement'
 *       400:
 *         description: Invalid input data
 *       404:
 *         description: Supplement not found
 */
  async updateSupplement(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensurePrincipalRole(req, res)) return;
      const supplementId = parseProductId(req.params.id);
      if (supplementId === null) return ResponseUtil.error(res, 'Invalid supplement ID', 400);
      const data = UpdateSupplementSchema.parse(req.body);
      const supplement = await this.supplementService.update(supplementId, req.user.id, data);
      return ResponseUtil.success(res, { supplement });
    } catch (error: any) {
      return ResponseUtil.error(res, error, error?.statusCode || (error instanceof ZodError ? 400 : 500));
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/{id}:
   *   delete:
   *     tags: [Supplements]
   *     summary: Delete supplement by ID
   *     security:
   *       - BearerAuth: []
   *     parameters:
   *       - name: id
   *         in: path
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Supplement deleted successfully
   *       404:
   *         description: Supplement not found
   */
  async deleteSupplement(req: AuthenticatedRequest, res: Response) {
    try {
      if (!this.ensurePrincipalRole(req, res)) return;
      const supplementId = parseProductId(req.params.id);
      if (supplementId === null) return ResponseUtil.error(res, 'Invalid supplement ID', 400);
      await this.supplementService.delete(supplementId, req.user.id);
      return ResponseUtil.success(res, null, 'Supplement deleted successfully');
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/search:
   *   get:
   *     tags: [Supplements]
   *     summary: Search supplements
   *     parameters:
   *       - name: q
   *         in: query
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Search results retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 supplements:
   *                   type: array
   *                   items:
   *                     $ref: '#/components/schemas/Supplement'
   *       400:
   *         description: Search query is required
   */
  async searchSupplements(req: AuthenticatedRequest, res: Response) {
    try {
      const query = req.query.q as string;
      const brand = (req.query.brand as string) || undefined;
      if (!query) {
        return ResponseUtil.error(res, 'Search query is required', 400);
      }

      const supplements = await this.supplementService.search(query, brand);
      return ResponseUtil.success(res, { supplements: supplements.map(toPublicSupplement) });
    } catch (error) {
      return ResponseUtil.error(res, error as string);
    }
  }

  async getImageSuggestions(req: AuthenticatedRequest, res: Response) {
    try {
      const query = String(req.query.q || '').trim();
      if (query.length < 2) {
        return ResponseUtil.success(res, { suggestions: [] });
      }
      const suggestions = await this.supplementService.findImageSuggestions(query);
      return ResponseUtil.success(res, { suggestions });
    } catch (error) {
      return ResponseUtil.error(res, 'Failed to retrieve image suggestions', 500, error);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/upload-image:
   *   post:
   *     tags: [Supplements]
   *     summary: Upload an image for a supplement
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             properties:
   *               image:
   *                 type: string
   *                 format: binary
   *                 description: Image file to upload
   *     responses:
   *       200:
   *         description: Image uploaded successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 imageUrl:
   *                   type: string
   *                 publicId:
   *                   type: string
   *       400:
   *         description: No image file provided
   *       403:
   *         description: Only principals can upload images
   */
  async uploadImage(req: AuthenticatedRequest, res: Response) {
    try {
      if (!['principal', 'wholesaler'].includes(req.user.role)) {
        return ResponseUtil.error(res, 'Only principals and wholesalers can upload images', 403);
      }

      if (!req.file) {
        return ResponseUtil.error(res, 'No image file provided', 400);
      }

      const result = await cloudinaryService.uploadFile(req.file, 'supplements');
      
      return ResponseUtil.success(res, {
        imageUrl: result.url,
        publicId: result.publicId,
      }, 'Image uploaded successfully');
    } catch (error) {
      return ResponseUtil.error(res, (error as Error).message);
    }
  }

  /**
   * @swagger
   * /api/v2/supplements/upload-image-base64:
   *   post:
   *     tags: [Supplements]
   *     summary: Upload a base64 encoded image for a supplement
   *     security:
   *       - BearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               image:
   *                 type: string
   *                 description: Base64 encoded image data
   *     responses:
   *       200:
   *         description: Image uploaded successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 imageUrl:
   *                   type: string
   *                 publicId:
   *                   type: string
   *       400:
   *         description: No image data provided
   *       403:
   *         description: Only principals can upload images
   */
  async uploadImageBase64(req: AuthenticatedRequest, res: Response) {
    try {
      if (!['principal', 'wholesaler'].includes(req.user.role)) {
        return ResponseUtil.error(res, 'Only principals and wholesalers can upload images', 403);
      }

      const { image } = req.body;
      if (!image) {
        return ResponseUtil.error(res, 'No image data provided', 400);
      }

      const result = await cloudinaryService.uploadBase64(image, 'supplements');
      
      return ResponseUtil.success(res, {
        imageUrl: result.url,
        publicId: result.publicId,
      }, 'Image uploaded successfully');
    } catch (error) {
      return ResponseUtil.error(res, (error as Error).message);
    }
  }
}
