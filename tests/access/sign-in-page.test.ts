import { describe, expect, it } from 'bun:test'
import signInPage from '../../app/Middleware/SignInPage'

describe('the account pages that come with the framework', () => {
  it('lead to ours, with whatever was in the address', async () => {
    const leadsTo = async (path: string) => {
      const answer = await (signInPage as any).handle(new Request(`https://infra.example.com${path}`)).catch((response: Response) => response)
      return [answer.status, answer.headers.get('location')]
    }
    expect(await leadsTo('/register?invite=abc')).toEqual([302, '/auth/register?invite=abc'])
    expect(await leadsTo('/login')).toEqual([302, '/auth/login'])
    expect(await leadsTo('/forgot-password')).toEqual([302, '/auth/forgot'])
  })

  it('are all replaced', async () => {
    for (const page of ['login', 'register', 'forgot-password', 'reset-password'])
      expect(await Bun.file(`resources/views/${page}.stx`).text()).toContain('sign-in-page')
  })
})
