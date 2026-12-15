import { Allow } from 'class-validator';

/**
 * Corpo de `POST /alloyal/organizations/:organization_id/orders`.
 *
 * Tudo opcional: o resgate com código manda o cupom na query e nenhum corpo;
 * o resgate presencial manda o cupom e a `confirmation_key` (lida no QR Code
 * da loja) no corpo. `@Allow` só impede o `whitelist` do `ValidationPipe` de
 * descartar os campos — a conferência é feita no controller, dentro do
 * contrato de erro da rota.
 */
export class AlloyalCouponRedeemRequestDto {
  @Allow()
  coupon_id?: string | number;

  @Allow()
  confirmation_key?: string;
}
