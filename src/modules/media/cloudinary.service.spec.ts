import { ConfigService } from '@nestjs/config';
import { CloudinaryService } from './cloudinary.service';
import { deliverySignature } from './cloudinary.service';

const svc = (secret = 'abcd') =>
  new CloudinaryService({ get: (k: string) => ({ CLOUDINARY_CLOUD_NAME: 'demo', CLOUDINARY_API_KEY: '123', CLOUDINARY_API_SECRET: secret })[k] } as ConfigService);

describe('CloudinaryService', () => {
  it('signs exactly like the Cloudinary docs example', () => {
    // https://cloudinary.com/documentation/authentication_signatures
    const sig = svc().sign({ eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', public_id: 'sample_image', timestamp: 1315060510 });
    expect(sig).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  it('pins folder, formats and overwrite inside the signature', () => {
    const s = svc();
    const { fields, uploadUrl } = s.signUpload('u1', 'video');
    expect(uploadUrl).toBe('https://api.cloudinary.com/v1_1/demo/video/upload');
    expect(fields.public_id).toMatch(/^liveza\/dev\/video\/u1\/[0-9a-f]{24}$/);
    const { api_key, signature, ...signed } = fields;
    expect(signature).toBe(s.sign(signed));
    expect(signed.allowed_formats).toBe('mp4,mov,webm');
  });

  it('refuses another user\'s file before calling Cloudinary', async () => {
    await expect(svc().verifyUpload('u1', 'avatar', 'liveza/dev/avatar/u2/abc')).rejects.toMatchObject({ response: { code: 'MEDIA_NOT_OWNED' } });
    await expect(svc().verifyUpload('u1', 'avatar', 'liveza/dev/video/u1/abc')).rejects.toMatchObject({ response: { code: 'MEDIA_NOT_OWNED' } });
  });

  it('recovers the public_id from the delivery URLs it builds', () => {
    const s = svc();
    const r = { public_id: 'liveza/dev/avatar/u1/abc123', version: 17 };
    expect(s.publicIdFromUrl(s.imageUrl(r, 'c_fill,w_400'))).toBe(r.public_id);
    expect(s.publicIdFromUrl(s.videoUrls(r).thumbnailUrl)).toBe(r.public_id);
    expect(s.publicIdFromUrl('https://example.com/x.jpg')).toBeUndefined();
  });

  describe('verifyUpload', () => {
    const id = 'liveza/dev/video/u1/abc';
    let calls: string[];
    const respond = (resource: object) => {
      calls = [];
      global.fetch = jest.fn(async (url: string) => {
        calls.push(url);
        return { ok: true, status: 200, json: async () => resource } as Response;
      }) as unknown as typeof fetch;
    };
    const base = { public_id: id, version: 1, format: 'mp4', bytes: 1000, resource_type: 'video', secure_url: 'x' };

    it('asks Cloudinary for media metadata, accepts a short video', async () => {
      respond({ ...base, duration: 5 });
      await expect(svc().verifyUpload('u1', 'video', id)).resolves.toMatchObject({ duration: 5 });
      expect(calls[0]).toContain(`/resources/video/upload/${id}?media_metadata=true`);
    });

    it('rejects and deletes a video that is too long or has no readable duration', async () => {
      for (const extra of [{ duration: 301 }, {}]) {
        respond({ ...base, ...extra });
        await expect(svc().verifyUpload('u1', 'video', id)).rejects.toMatchObject({ response: { code: 'MEDIA_INVALID' } });
        expect(calls[1]).toContain('/video/destroy');
      }
    });

    it('rejects a format outside the rule even if Cloudinary accepted it', async () => {
      respond({ ...base, public_id: 'liveza/dev/avatar/u1/a', resource_type: 'image', format: 'gif' });
      await expect(svc().verifyUpload('u1', 'avatar', 'liveza/dev/avatar/u1/a')).rejects.toMatchObject({ response: { code: 'MEDIA_INVALID' } });
    });
  });
});

describe('deliverySignature', () => {
  it('matches the worked example in Cloudinary docs', () => {
    expect(deliverySignature('c_fill,w_300,h_250/e_grayscale/sample-authenticated.png', 'abcd')).toBe('iDy_JeBq');
  });
});
