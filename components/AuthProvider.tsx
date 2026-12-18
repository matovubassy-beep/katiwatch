'use client'

import { createContext, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation'
import type { Session, User } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { logger } from '@/lib/logger'

// Import debug utilities for development
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  import('@/lib/utils/clearOldWatchlist');
}

interface AuthContextType {
  user: User | null
  loading: boolean
  isPremium: boolean
  refreshPremiumStatus: () => Promise<void>
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>
  signInWithGoogle: () => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
  resetPassword: (email: string) => Promise<{ error: Error | null }>
  updatePassword: (password: string) => Promise<{ error: Error | null }>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

// Legacy key that used to hold a copy of the Supabase session (see initAuth)
const LEGACY_SESSION_KEY = 'katiwatch-auth-session'

/**
 * Ask the server to re-send the session cookies in a Set-Cookie header so
 * Safari doesn't expire them after 7 days (see app/api/auth/persist/route.ts).
 *
 * Only done when the access token has at least 5 minutes left: the browser
 * refreshes ~90s before expiry, so this request can never race a refresh and
 * echo back an already-rotated refresh token.
 */
const PERSIST_MIN_SECONDS_LEFT = 5 * 60
function persistSessionCookies(session: Session | null) {
  if (!session?.expires_at) return
  const secondsLeft = session.expires_at - Math.floor(Date.now() / 1000)
  if (secondsLeft < PERSIST_MIN_SECONDS_LEFT) return
  fetch('/api/auth/persist', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
    .catch(() => {}) // best effort; the session still works without it
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [isPremium, setIsPremium] = useState(false)

  const router = useRouter()

  // Check premium status when user changes
  const checkPremiumStatus = async (currentUser: User | null) => {
    if (!currentUser) {
      setIsPremium(false)
      return
    }

    try {
      // Get user profile with subscription details including expiry date
      const { data: profile, error } = await supabase
        .from('profiles')
        .select('subscription, subscription_expiry_date')
        .eq('id', currentUser.id)
        .maybeSingle()
      
      if (error) {
        logger.error('Error fetching profile for premium check:', error)
        return
      }

      if (!profile) {
        logger.log('No profile found')
        setIsPremium(false)
        return
      }

      // Check if subscription exists and is not expired
      const hasSubscription = profile.subscription && profile.subscription !== 'free'
      const isNotExpired = profile.subscription_expiry_date && 
                          new Date(profile.subscription_expiry_date) > new Date()
      
      const isPremiumUser = !!(hasSubscription && isNotExpired)
      
      logger.log('Premium status check:', {
        hasSubscription,
        subscription: profile.subscription,
        expiryDate: profile.subscription_expiry_date,
        isNotExpired,
        isPremiumUser
      })
      
      setIsPremium(isPremiumUser)
    } catch (error) {
      logger.error('Error checking premium status:', error)
    }
  }

  useEffect(() => {
    logger.log('AuthProvider: Initializing auth state')
    
    // Add a fallback timeout to ensure loading never gets stuck
    const loadingTimeout = setTimeout(() => {
      console.warn('Auth loading timeout reached, forcing loading to false')
      setLoading(false)
    }, 10000) // 10 second timeout

    const initAuth = async () => {
      try {
        // Remove the legacy localStorage copy of the session. Supabase rotates
        // the refresh token on every refresh (including server-side refreshes
        // this copy never saw), so restoring it replayed an already-used token
        // and Supabase answered by revoking the session. It also left raw
        // tokens readable by any script on the page.
        localStorage.removeItem(LEGACY_SESSION_KEY);

        const { data: { session }, error } = await supabase.auth.getSession();

        if (error) {
          console.error('AuthProvider: Error getting session (network/timeout):', error)
          // Do NOT clear the user state on a transient network error!
        } else {
          console.log('AuthProvider: Got session', session?.user?.email || 'no user')
          setUser(session?.user ?? null)
          
          // Check premium status but don't block loading state
          if (session?.user) {
            console.log('AuthProvider: Checking premium status for user')
            checkPremiumStatus(session.user).catch(console.error)
          } else {
            setIsPremium(false)
          }
        }
      } catch (err) {
        console.error('AuthProvider: Uncaught error getting session:', err)
      } finally {
        console.log('AuthProvider: Setting loading to false')
        setLoading(false)
        clearTimeout(loadingTimeout)
      }
    };

    initAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, session) => {
        console.log('AuthProvider: Auth state changed', event, session?.user?.email || 'no user')

        // Intercept password recovery — do NOT sign the user in.
        // Redirect them to the reset-password page to set a new password.
        if (event === 'PASSWORD_RECOVERY') {
          setLoading(false)
          clearTimeout(loadingTimeout)
          router.push('/reset-password')
          return
        }

        // The browser has just written (or loaded) the session cookies:
        // re-issue them from the server so Safari keeps them past 7 days.
        if (
          event === 'INITIAL_SESSION' ||
          event === 'SIGNED_IN' ||
          event === 'TOKEN_REFRESHED' ||
          event === 'USER_UPDATED'
        ) {
          persistSessionCookies(session)
        }

        if (event === 'INITIAL_SESSION') {
          // Handled primarily by initAuth, but we can set state here if it's available
          if (session?.user) {
            setUser(session.user)
            checkPremiumStatus(session.user).catch(console.error)
          }
        } else if (event === 'SIGNED_OUT') {
          // Explicitly clear state on verifiable logouts
          setUser(null)
          setIsPremium(false)
        } else if (session?.user) {
          // For events like SIGNED_IN or TOKEN_REFRESHED where we have a user
          setUser(session.user)
          // Don't await this to prevent blocking the auth state change
          checkPremiumStatus(session.user).catch(console.error)
        }

        setLoading(false)
        clearTimeout(loadingTimeout)
      }
    )

    return () => {
      subscription.unsubscribe()
      clearTimeout(loadingTimeout)
    }
  }, [])

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    })
    return { error }
  }

  const signUp = async (email: string, password: string) => {
    const { error } = await supabase.auth.signUp({
      email,
      password,
    })
    return { error }
  }

  const signInWithGoogle = async () => {
    // Use the canonical redirect URL - must match Supabase OAuth settings exactly
    let redirectUrl = `${window.location.origin}/auth/callback`
    
    // For production environments with custom domains, ensure the URL is correct
    // Remove trailing slashes and normalize
    redirectUrl = redirectUrl.replace(/\/$/, '')

    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
          // 'select_account' shows Google's one-tap account picker instead of
          // the full permission screen on every login. access_type 'offline'
          // was removed: it only asks Google for its own refresh token
          // (provider_refresh_token), which this app never uses. Our login
          // session is kept alive by Supabase's refresh token, not Google's.
          queryParams: {
            prompt: 'select_account'
          }
        }
      })
      return { error }
    } catch (err) {
      return { error: err instanceof Error ? err : new Error('Unknown error') }
    }
  }

  const signOut = async () => {
    // scope 'local' ends the session on THIS device only. The default
    // ('global') revokes every session the user has, so logging out on a
    // phone also logged them out of their laptop, TV and anyone sharing
    // the account.
    await supabase.auth.signOut({ scope: 'local' })
  }

  const resetPassword = async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/reset-password`,
    })
    return { error }
  }

  const updatePassword = async (password: string) => {
    const { error } = await supabase.auth.updateUser({
      password: password,
    })
    return { error }
  }

  // Expose a function to force-refresh premium status (e.g. after payment)
  const refreshPremiumStatus = async () => {
    if (user) {
      await checkPremiumStatus(user)
    }
  }

  const value = {
    user,
    loading,
    isPremium,
    refreshPremiumStatus,
    signIn,
    signUp,
    signInWithGoogle,
    signOut,
    resetPassword,
    updatePassword,
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}