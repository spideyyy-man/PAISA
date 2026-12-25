import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { DarkTheme, NavigationContainer, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackNavigationOptions } from '@react-navigation/native-stack';
import { colors, fonts, useMotionOff } from '../../design-system';
import { useSession } from '../state/session';
import type { AppStackParams, AuthStackParams, OnboardingParams, TabParams } from './routes';
import { TabBar } from './TabBar';
import { BootScreen } from '../../features/boot/BootScreen';
import { LockScreen } from '../../features/auth/LockScreen';
import { WelcomeScreen } from '../../features/auth/WelcomeScreen';
import { SignInScreen } from '../../features/auth/SignInScreen';
import { SignUpScreen } from '../../features/auth/SignUpScreen';
import { PasswordRecoveryScreen } from '../../features/auth/PasswordRecoveryScreen';
import { RecoveryCodeScreen } from '../../features/auth/RecoveryCodeScreen';
import { IntroScreen } from '../../features/onboarding/IntroScreen';
import { OnboardingAccountsScreen } from '../../features/onboarding/OnboardingAccountsScreen';
import { OnboardingReviewScreen } from '../../features/onboarding/OnboardingReviewScreen';
import { CollectionScreen } from '../../features/collection/CollectionScreen';
import { CollectionHealthScreen } from '../../features/collection/CollectionHealthScreen';
import { ImportStatementScreen } from '../../features/collection/ImportStatementScreen';
import { ShareReceiptScreen } from '../../features/collection/ShareReceiptScreen';
import { PaymentSourcesScreen } from '../../features/accounts/PaymentSourcesScreen';
import { HomeScreen } from '../../features/home/HomeScreen';
import { TransactionsScreen } from '../../features/transactions/TransactionsScreen';
import { TransactionDetailsScreen } from '../../features/transactions/TransactionDetailsScreen';
import { PendingScreen } from '../../features/transactions/PendingScreen';
import { AddTransactionScreen } from '../../features/add-transaction/AddTransactionScreen';
import { AccountsScreen } from '../../features/accounts/AccountsScreen';
import { AccountDetailsScreen } from '../../features/accounts/AccountDetailsScreen';
import { AccountFormScreen } from '../../features/accounts/AccountFormScreen';
import { ReconcileScreen } from '../../features/accounts/ReconcileScreen';
import { AnalyticsScreen } from '../../features/analytics/AnalyticsScreen';
import { CategoryReportScreen } from '../../features/analytics/CategoryReportScreen';
import { SettingsScreen } from '../../features/settings/SettingsScreen';
import { ProfileScreen, SecurityScreen } from '../../features/settings/ProfileSecurityScreens';
import { ChangePasswordScreen } from '../../features/settings/ChangePasswordScreen';
import { CategoriesScreen } from '../../features/settings/CategoriesScreen';
import { AboutScreen, PreferencesScreen } from '../../features/settings/PreferencesAboutScreens';
import { BackupScreen } from '../../features/settings/BackupScreen';
import { RestoreScreen } from '../../features/settings/RestoreScreen';
import { DeleteDataScreen } from '../../features/settings/DeleteDataScreen';
import { NotificationsScreen } from '../../features/notifications/NotificationsScreen';
import { ImportHistoryScreen } from '../../features/review/ReviewScreens';
import { UnmatchedReviewScreen } from '../../features/review/UnmatchedReviewScreen';
import { DuplicateReviewScreen } from '../../features/review/DuplicateReviewScreen';

const Root = createNativeStackNavigator();
const Auth = createNativeStackNavigator<AuthStackParams>();
const Onboarding = createNativeStackNavigator<OnboardingParams>();
const App = createNativeStackNavigator<AppStackParams>();
const Tabs = createBottomTabNavigator<TabParams>();

const theme: Theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg, card: colors.bg, text: colors.white, primary: colors.lime, border: colors.divider, notification: colors.lime },
  fonts: {
    regular: { fontFamily: fonts.regular, fontWeight: '400' },
    medium: { fontFamily: fonts.medium, fontWeight: '500' },
    bold: { fontFamily: fonts.bold, fontWeight: '700' },
    heavy: { fontFamily: fonts.bold, fontWeight: '700' },
  },
};

function MainTabs() {
  const off = useMotionOff();
  return (
    <Tabs.Navigator tabBar={(p) => <TabBar {...p} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg }, animation: off ? 'none' : 'fade' }}>
      <Tabs.Screen name="Home" component={HomeScreen} />
      <Tabs.Screen name="Pending" component={PendingScreen} />
      <Tabs.Screen name="Transactions" component={TransactionsScreen} />
      <Tabs.Screen name="Accounts" component={AccountsScreen} />
      <Tabs.Screen name="Analytics" component={AnalyticsScreen} />
    </Tabs.Navigator>
  );
}

/** Branches render from session state, so back can never return to auth or another user's screens. */
export function RootNavigator() {
  const status = useSession((s) => s.status);
  const showCode = useSession((s) => !!s.pendingRecoveryCode || s.recoveryCodeMissing);
  const hasUsers = useSession((s) => s.hasUsers);
  const off = useMotionOff();
  const stack: NativeStackNavigationOptions = { headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: off ? 'none' : 'slide_from_right' };

  return (
    <NavigationContainer theme={theme}>
      <Root.Navigator screenOptions={{ headerShown: false, animation: off ? 'none' : 'fade' }}>
        {status === 'booting' || status === 'fatal' ? (
          <Root.Screen name="Boot" component={BootScreen} />
        ) : status === 'locked' ? (
          <Root.Screen name="Lock" component={LockScreen} />
        ) : status === 'signedOut' ? (
          <Root.Screen name="AuthFlow">
            {() => (
              <Auth.Navigator screenOptions={stack} initialRouteName={hasUsers ? 'SignIn' : 'Welcome'}>
                <Auth.Screen name="Welcome" component={WelcomeScreen} />
                <Auth.Screen name="SignIn" component={SignInScreen} />
                <Auth.Screen name="SignUp" component={SignUpScreen} />
                <Auth.Screen name="PasswordRecovery" component={PasswordRecoveryScreen} />
                <Auth.Screen name="Restore" component={RestoreScreen} />
              </Auth.Navigator>
            )}
          </Root.Screen>
        ) : status === 'onboarding' ? (
          <Root.Screen name="OnboardingFlow">
            {() => (
              <Onboarding.Navigator screenOptions={stack} initialRouteName={showCode ? 'RecoveryCode' : 'Intro'}>
                <Onboarding.Screen name="RecoveryCode" component={RecoveryCodeScreen} />
                <Onboarding.Screen name="Intro" component={IntroScreen} />
                <Onboarding.Screen name="Accounts" component={OnboardingAccountsScreen} />
                <Onboarding.Screen name="AccountForm" component={AccountFormScreen} />
                <Onboarding.Screen name="PaymentSources" component={PaymentSourcesScreen} />
                <Onboarding.Screen name="Collection" component={CollectionScreen} />
                <Onboarding.Screen name="Review" component={OnboardingReviewScreen} />
              </Onboarding.Navigator>
            )}
          </Root.Screen>
        ) : (
          <Root.Screen name="AppFlow">
            {() => (
              <App.Navigator screenOptions={stack} initialRouteName={showCode ? 'RecoveryCode' : 'MainTabs'}>
                <App.Screen name="MainTabs" component={MainTabs} />
                <App.Screen name="AddTransaction" component={AddTransactionScreen} options={{ presentation: 'modal', animation: off ? 'none' : 'slide_from_bottom' }} />
                <App.Screen name="EditTransaction" component={AddTransactionScreen} />
                <App.Screen name="TransactionDetails" component={TransactionDetailsScreen} />
                <App.Screen name="AccountDetails" component={AccountDetailsScreen} />
                <App.Screen name="AccountForm" component={AccountFormScreen} />
                <App.Screen name="Reconcile" component={ReconcileScreen} />
                <App.Screen name="Notifications" component={NotificationsScreen} />
                <App.Screen name="CategoryReport" component={CategoryReportScreen} />
                <App.Screen name="UnmatchedReview" component={UnmatchedReviewScreen} />
                <App.Screen name="DuplicateReview" component={DuplicateReviewScreen} />
                <App.Screen name="ImportStatement" component={ImportStatementScreen} />
                <App.Screen name="ImportHistory" component={ImportHistoryScreen} />
                <App.Screen name="Settings" component={SettingsScreen} />
                <App.Screen name="Profile" component={ProfileScreen} />
                <App.Screen name="Security" component={SecurityScreen} />
                <App.Screen name="ChangePassword" component={ChangePasswordScreen} />
                <App.Screen name="Categories" component={CategoriesScreen} />
                <App.Screen name="PaymentSources" component={PaymentSourcesScreen} />
                <App.Screen name="Collection" component={CollectionScreen} />
                <App.Screen name="CollectionHealth" component={CollectionHealthScreen} />
                <App.Screen name="ShareReceipt" component={ShareReceiptScreen} />
                <App.Screen name="Backup" component={BackupScreen} />
                <App.Screen name="Restore" component={RestoreScreen} />
                <App.Screen name="DeleteData" component={DeleteDataScreen} />
                <App.Screen name="Preferences" component={PreferencesScreen} />
                <App.Screen name="About" component={AboutScreen} />
                <App.Screen name="RecoveryCode" component={RecoveryCodeScreen} />
              </App.Navigator>
            )}
          </Root.Screen>
        )}
      </Root.Navigator>
    </NavigationContainer>
  );
}
