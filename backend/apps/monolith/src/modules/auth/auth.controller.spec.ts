import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LogoutDto } from './dto/logout.dto';

describe('AuthController logout', () => {
  it('uses the authenticated user ID instead of a client-supplied ID', async () => {
    const authService = { logout: jest.fn().mockResolvedValue({ loggedOut: true }) };
    const controller = new AuthController(authService as unknown as AuthService);

    await controller.logout('verified-user', {
      userId: 'untrusted-user',
      sessionId: 'session-id',
    } as LogoutDto);

    expect(authService.logout).toHaveBeenCalledWith({
      userId: 'verified-user',
      sessionId: 'session-id',
    });
  });
});
