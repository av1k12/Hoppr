export const DEFAULT_FROM = 'Hoppr <noreply@hoppr.party>';

export function randomFourDigitCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(1000 + (bytes[0] % 9000));
}

type BrandedEmailCopy = {
  subtitle: string;
  instruction: string;
};

export function brandedEmailHtml(code: string, copy: BrandedEmailCopy): string {
  return `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background:#F9FAFB;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background-color:#F9FAFB;padding:40px 16px;">
      <tr>
        <td align="center" style="padding:0;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:480px;width:100%;margin:0 auto;background-color:#FFFFFF;border-radius:16px;border:1px solid #E5E7EB;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);">
            <tr>
              <td style="background-color:#FFFFFF;padding:28px 28px 8px 28px;">
                <div style="font-size:26px;font-weight:800;line-height:1.2;color:#FF5500;letter-spacing:-0.4px;">Hoppr</div>
                <div style="margin-top:6px;font-size:13px;font-weight:500;line-height:1.3;color:#6B7280;">${copy.subtitle}</div>
              </td>
            </tr>
            <tr>
              <td style="background-color:#FFFFFF;padding:20px 28px 8px 28px;">
                <p style="margin:0;font-size:15px;line-height:22px;color:#374151;">
                  ${copy.instruction}
                </p>
                <div style="margin:24px 0;padding:20px;text-align:center;background-color:#FFF7ED;border:1.5px solid #FFEDD5;border-radius:12px;">
                  <div style="font-family:'Courier New',Courier,monospace;font-size:38px;font-weight:800;letter-spacing:10px;line-height:1.2;color:#FF5500;">
                    ${code}
                  </div>
                </div>
                <p style="margin:0 0 20px 0;font-size:13px;line-height:20px;color:#9CA3AF;">
                  This code expires in 10 minutes. If you did not request this, please disregard.
                </p>
              </td>
            </tr>
            <tr>
              <td style="background-color:#FFFFFF;padding:0 28px 28px 28px;">
                <div style="border-top:1px solid #F3F4F6;padding-top:16px;font-size:12px;line-height:18px;color:#9CA3AF;">
                  Hoppr Campus Corridor
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
