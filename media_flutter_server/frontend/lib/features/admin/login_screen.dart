import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api_client.dart';
import '../../core/site_provider.dart';
import '../../design/glass.dart';
import '../../design/tokens.dart';
import '../../design/ui.dart';

/// The way into the admin panel: one password, no username.
///
/// There is no user table on the server and no account to look up — the
/// password is compared against `ADMIN_PASSWORD` from the environment and the
/// response sets a signed, HttpOnly cookie. That means this screen has no
/// "forgot password" and no verification step by design: both are meaningless
/// when the credential is an environment variable.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.onNavigate});

  /// Navigates to an app location once the cookie is set.
  final void Function(String location) onNavigate;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final TextEditingController _password = TextEditingController();

  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  /// Turns the server's answer into something an operator can act on.
  ///
  /// 401 and 429 are handled separately because they mean different things: one
  /// is a wrong password, the other is the server deliberately slowing down
  /// repeated guesses. Showing "Incorrect password" for a rate limit would send
  /// an admin to check a password that is actually correct.
  String _describe(ApiError err) {
    if (err.status == 401) return 'Incorrect password.';
    if (err.status == 429) {
      return 'Too many attempts. Wait a minute, then try again.';
    }
    return err.message;
  }

  Future<void> _submit() async {
    if (_busy) return;

    final api = context.read<SiteProvider>().api;
    final password = _password.text;

    if (password.isEmpty) {
      setState(() => _error = 'Enter the admin password.');
      return;
    }

    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });

    try {
      await api.adminLogin(password);
      if (!mounted) return;
      // The cookie is set; the shell re-checks the session on navigation and
      // will now let the dashboard through.
      widget.onNavigate('/admin/dashboard');
    } on ApiError catch (err) {
      if (mounted) setState(() => _error = _describe(err));
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not reach the server. Is it running?');
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = context.tokens;

    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(Gap.lg),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 380),
          child: Glass(
            padding: const EdgeInsets.all(Gap.xxl),
            sheen: false,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                Center(
                  child: Container(
                    width: 48,
                    height: 48,
                    decoration: BoxDecoration(
                      gradient: t.accentGradient,
                      borderRadius: BorderRadius.circular(16),
                      boxShadow: t.accentGlow(),
                    ),
                    child: Icon(Icons.lock_outline, size: 20, color: t.voidBase),
                  ),
                ),
                Gap.hLg,
                Text(
                  'Control room',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontFamily: Typo.display,
                    fontSize: 26,
                    color: t.ink,
                  ),
                ),
                Gap.hXs,
                Text(
                  'Enter the admin password to continue',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontFamily: Typo.sans, fontSize: 13, color: t.inkDim),
                ),
                Gap.hXl,
                GlassTextField(
                  controller: _password,
                  label: 'Admin password',
                  obscure: true,
                  enabled: !_busy,
                  keyboardType: TextInputType.visiblePassword,
                  prefixIcon: Icons.key_outlined,
                  onSubmitted: (_) => _submit(),
                ),
                if (_error != null) ...[
                  Gap.hSm,
                  Text(
                    _error!,
                    style: TextStyle(fontFamily: Typo.sans, fontSize: 12, color: t.danger),
                  ),
                ],
                Gap.hLg,
                AccentButton(
                  label: 'Sign in',
                  icon: Icons.shield_outlined,
                  onPressed: _submit,
                  loading: _busy,
                  expanded: true,
                ),
                Gap.hXl,
                Text(
                  'This control room is available on your local network only.\n'
                  'Set ADMIN_PASSWORD in .env, then restart the container.',
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontFamily: Typo.mono,
                    fontSize: 10,
                    height: 1.6,
                    color: t.inkFaint,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
