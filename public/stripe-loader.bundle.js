(() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));

  // node_modules/@stripe/connect-js/dist/pure.js
  var require_pure = __commonJS({
    "node_modules/@stripe/connect-js/dist/pure.js"(exports) {
      "use strict";
      Object.defineProperty(exports, "__esModule", { value: true });
      var connectElementTagNames = ["account-onboarding", "disputes-list", "payments", "payment-details", "payment-disputes", "payment-method-settings", "payouts", "payouts-list", "payout-details", "balances", "account-management", "notification-banner", "instant-payouts-promotion", "issuing-card", "issuing-cards-list", "financial-account", "financial-account-transactions", "documents", "tax-registrations", "tax-settings", "terminal-hardware-orders", "terminal-hardware-shop", "balance-report", "payout-reconciliation-report", "reporting-chart"];
      var ConnectElementCommonMethodConfig = {
        setOnLoadError: (_listener) => {
        },
        setOnLoaderStart: (_listener) => {
        }
      };
      var ConnectElementCustomMethodConfig = {
        "payment-method-settings": {
          setPaymentMethodConfiguration: (_paymentMethodConfiguration) => {
          }
        },
        "account-onboarding": {
          setFullTermsOfServiceUrl: (_termOfServiceUrl) => {
          },
          setRecipientTermsOfServiceUrl: (_recipientTermsOfServiceUrl) => {
          },
          setPrivacyPolicyUrl: (_privacyPolicyUrl) => {
          },
          setSkipTermsOfServiceCollection: (_skipTermsOfServiceCollection) => {
          },
          setCollectionOptions: (_collectionOptions) => {
          },
          setOnExit: (_listener) => {
          },
          setOnStepChange: (_listener) => {
          }
        },
        "account-management": {
          setCollectionOptions: (_collectionOptions) => {
          },
          setOnSectionOpen: (_listener) => {
          }
        },
        "notification-banner": {
          setCollectionOptions: (_collectionOptions) => {
          },
          setOnNotificationsChange: (_listener) => {
          }
        },
        "instant-payouts-promotion": {
          setOnInstantPayoutsPromotionLoaded: (_listener) => {
          },
          setOnInstantPayoutCreated: (_listener) => {
          }
        },
        "issuing-card": {
          setDefaultCard: (_defaultCard) => {
          },
          setCardSwitching: (_cardSwitching) => {
          },
          setFetchEphemeralKey: (_fetchEphemeralKey) => {
          },
          setShowSpendControls: (_showSpendControls) => {
          }
        },
        "issuing-cards-list": {
          setFetchEphemeralKey: (_fetchEphemeralKey) => {
          },
          setShowSpendControls: (_showSpendControls) => {
          },
          setIssuingProgram: (_issuingProgram) => {
          }
        },
        "financial-account": {
          setFinancialAccount: (_financialAccount) => {
          }
        },
        "financial-account-transactions": {
          setFinancialAccount: (_financialAccount) => {
          }
        },
        payments: {
          setDefaultFilters: (_filters) => {
          }
        },
        "payment-details": {
          setPayment: (_payment) => {
          },
          setOnClose: (_listener) => {
          }
        },
        "payment-disputes": {
          setPayment: (_payment) => {
          },
          setOnDisputesLoaded: (_listener) => {
          }
        },
        "tax-settings": {
          setHideProductTaxCodeSelector: (_hidden) => {
          },
          setDisplayHeadOfficeCountries: (_countries) => {
          },
          setOnTaxSettingsUpdated: (_listener) => {
          }
        },
        "tax-registrations": {
          setOnAfterTaxRegistrationAdded: (_listener) => {
          },
          setDisplayCountries: (_countries) => {
          },
          setOnAfterTaxRegistrationExpired: (_listener) => {
          }
        },
        "payout-details": {
          setPayout: (_payout) => {
          },
          setOnClose: (_listener) => {
          }
        },
        "terminal-hardware-shop": {
          setOnCheckoutFinished: (_listener) => {
          }
        },
        "reporting-chart": {
          setReportName: (_reportName) => {
          },
          setIntervalStart: (_intervalStart) => {
          },
          setIntervalEnd: (_intervalEnd) => {
          },
          setIntervalType: (_intervalType) => {
          },
          setHeight: (_height) => {
          }
        },
        "payout-reconciliation-report": {
          setOnReportAvailabilityLoaded: (_listener) => {
          }
        }
      };
      var EXISTING_SCRIPT_MESSAGE = "loadConnect was called but an existing Connect.js script already exists in the document; existing script parameters will be used";
      var V0_URL = "https://connect-js.stripe.com/v0.1/connect.js";
      var V1_URL = "https://connect-js.stripe.com/v1.0/connect.js";
      var findScript = () => {
        return document.querySelectorAll(`script[src="${V1_URL}"]`)[0] || document.querySelectorAll(`script[src="${V0_URL}"]`)[0] || null;
      };
      var injectScript = () => {
        const script = document.createElement("script");
        script.src = V1_URL;
        const head = document.head;
        if (!head) {
          throw new Error("Expected document.head not to be null. Connect.js requires a <head> element.");
        }
        document.head.appendChild(script);
        return script;
      };
      var componentNameMapping = connectElementTagNames.reduce((acc, name) => {
        acc[name] = `stripe-connect-${name}`;
        return acc;
      }, {});
      var stripePromise = null;
      var isWindowStripeConnectDefined = (stripeConnect) => {
        return !!(stripeConnect && typeof stripeConnect === "object" && "init" in stripeConnect && typeof stripeConnect.init === "function");
      };
      var loadScript = () => {
        if (stripePromise !== null) {
          return stripePromise;
        }
        stripePromise = new Promise((resolve, reject) => {
          if (typeof window === "undefined") {
            reject("ConnectJS won't load when rendering code in the server - it can only be loaded on a browser. This error is expected when loading ConnectJS in SSR environments, like NextJS. It will have no impact in the UI, however if you wish to avoid it, you can switch to the `pure` version of the connect.js loader: https://github.com/stripe/connect-js#importing-loadconnect-without-side-effects.");
            return;
          }
          if (isWindowStripeConnectDefined(window.StripeConnect)) {
            console.warn(EXISTING_SCRIPT_MESSAGE);
            const wrapper = createWrapper(window.StripeConnect);
            resolve(wrapper);
            return;
          }
          try {
            let script = findScript();
            if (script) {
              console.warn(EXISTING_SCRIPT_MESSAGE);
            } else if (!script) {
              script = injectScript();
            }
            script.addEventListener("load", () => {
              if (isWindowStripeConnectDefined(window.StripeConnect)) {
                const wrapper = createWrapper(window.StripeConnect);
                resolve(wrapper);
              } else {
                reject(new Error("Connect.js did not load the necessary objects"));
              }
            });
            script.addEventListener("error", () => {
              reject(new Error("Failed to load Connect.js"));
            });
          } catch (error) {
            reject(error);
          }
        });
        return stripePromise;
      };
      var hasCustomMethod = (tagName) => {
        return tagName in ConnectElementCustomMethodConfig;
      };
      var initStripeConnect = (stripePromise2, initParams) => {
        var _a;
        const eagerClientSecretPromise = (() => {
          try {
            return initParams.fetchClientSecret();
          } catch (error) {
            return Promise.reject(error);
          }
        })();
        const metaOptions = (_a = initParams.metaOptions) !== null && _a !== void 0 ? _a : {};
        const stripeConnectInstance = stripePromise2.then((wrapper) => wrapper.initialize(Object.assign(Object.assign({}, initParams), {
          metaOptions: Object.assign(Object.assign({}, metaOptions), {
            eagerClientSecretPromise
          })
        })));
        return {
          create: (tagName) => {
            let htmlName = componentNameMapping[tagName];
            if (!htmlName) {
              htmlName = tagName;
            }
            const element = document.createElement(htmlName);
            const customMethods = hasCustomMethod(tagName) ? ConnectElementCustomMethodConfig[tagName] : {};
            const methods = Object.assign(Object.assign({}, customMethods), ConnectElementCommonMethodConfig);
            for (const method in methods) {
              element[method] = function(value) {
                stripeConnectInstance.then(() => {
                  if (!this[`${method}InternalOnly`]) {
                    throw new Error(`Method ${method} is not available in the ${tagName} HTML element. Are you using a supported version of the "@stripe/connect-js" package? Using version: 3.5.1`);
                  }
                  this[`${method}InternalOnly`](value);
                });
              };
            }
            stripeConnectInstance.then((instance) => {
              if (!element.isConnected && !element.setConnector) {
                const oldDisplay = element.style.display;
                element.style.display = "none";
                document.body.appendChild(element);
                document.body.removeChild(element);
                element.style.display = oldDisplay;
              }
              if (!element || !element.setConnector) {
                throw new Error(`Element ${tagName} was not transformed into a custom element. Are you using a documented component? See https://docs.stripe.com/connect/supported-embedded-components for a list of supported components`);
              }
              element.setConnector(instance.connect);
            });
            return element;
          },
          update: (updateOptions) => {
            stripeConnectInstance.then((instance) => {
              instance.update(updateOptions);
            });
          },
          debugInstance: () => {
            return stripeConnectInstance;
          },
          logout: () => {
            return stripeConnectInstance.then((instance) => {
              return instance.logout();
            });
          }
        };
      };
      var createWrapper = (stripeConnect) => {
        window.StripeConnect = window.StripeConnect || {};
        window.StripeConnect.optimizedLoading = true;
        const wrapper = {
          initialize: (params) => {
            var _a;
            const metaOptions = (_a = params.metaOptions) !== null && _a !== void 0 ? _a : {};
            const stripeConnectInstance = stripeConnect.init(Object.assign(Object.assign({}, params), {
              metaOptions: Object.assign(Object.assign({}, metaOptions), {
                sdk: true,
                sdkOptions: {
                  // This will be replaced by the npm package version when bundling
                  sdkVersion: "3.5.1"
                }
              })
            }));
            return stripeConnectInstance;
          }
        };
        return wrapper;
      };
      var loadConnectAndInitialize = (initParams) => {
        const maybeConnect = loadScript();
        if (initParams == null) {
          throw new Error("You must provide required parameters to initialize Connect");
        }
        return initStripeConnect(maybeConnect, initParams);
      };
      exports.ConnectElementCommonMethodConfig = ConnectElementCommonMethodConfig;
      exports.ConnectElementCustomMethodConfig = ConnectElementCustomMethodConfig;
      exports.connectElementTagNames = connectElementTagNames;
      exports.loadConnectAndInitialize = loadConnectAndInitialize;
    }
  });

  // node_modules/@stripe/connect-js/pure.js
  var require_pure2 = __commonJS({
    "node_modules/@stripe/connect-js/pure.js"(exports, module) {
      module.exports = require_pure();
    }
  });

  // node_modules/@stripe/stripe-js/dist/pure.js
  var require_pure3 = __commonJS({
    "node_modules/@stripe/stripe-js/dist/pure.js"(exports) {
      "use strict";
      Object.defineProperty(exports, "__esModule", { value: true });
      function _typeof(obj) {
        "@babel/helpers - typeof";
        if (typeof Symbol === "function" && typeof Symbol.iterator === "symbol") {
          _typeof = function(obj2) {
            return typeof obj2;
          };
        } else {
          _typeof = function(obj2) {
            return obj2 && typeof Symbol === "function" && obj2.constructor === Symbol && obj2 !== Symbol.prototype ? "symbol" : typeof obj2;
          };
        }
        return _typeof(obj);
      }
      var RELEASE_TRAIN = "endive";
      var runtimeVersionToUrlVersion = function runtimeVersionToUrlVersion2(version) {
        return version === 3 ? "v3" : version;
      };
      var ORIGIN = "https://js.stripe.com";
      var STRIPE_JS_URL = "".concat(ORIGIN, "/").concat(RELEASE_TRAIN, "/stripe.js");
      var V3_URL_REGEX = /^https:\/\/js\.stripe\.com\/v3\/?(\?.*)?$/;
      var STRIPE_JS_URL_REGEX = /^https:\/\/js\.stripe\.com\/(v3|[a-z]+)\/stripe\.js(\?.*)?$/;
      var EXISTING_SCRIPT_MESSAGE = "loadStripe.setLoadParameters was called but an existing Stripe.js script already exists in the document; existing script parameters will be used";
      var isStripeJSURL = function isStripeJSURL2(url) {
        return V3_URL_REGEX.test(url) || STRIPE_JS_URL_REGEX.test(url);
      };
      var findScript = function findScript2() {
        var scripts = document.querySelectorAll('script[src^="'.concat(ORIGIN, '"]'));
        for (var i = 0; i < scripts.length; i++) {
          var script = scripts[i];
          if (!isStripeJSURL(script.src)) {
            continue;
          }
          return script;
        }
        return null;
      };
      var injectScript = function injectScript2(params) {
        var queryString = params && !params.advancedFraudSignals ? "?advancedFraudSignals=false" : "";
        var script = document.createElement("script");
        script.src = "".concat(STRIPE_JS_URL).concat(queryString);
        var headOrBody = document.head || document.body;
        if (!headOrBody) {
          throw new Error("Expected document.body not to be null. Stripe.js requires a <body> element.");
        }
        headOrBody.appendChild(script);
        return script;
      };
      var registerWrapper = function registerWrapper2(stripe, startTime) {
        if (!stripe || !stripe._registerWrapper) {
          return;
        }
        stripe._registerWrapper({
          name: "stripe-js",
          version: "10.5.1",
          startTime
        });
      };
      var stripePromise = null;
      var onErrorListener = null;
      var onLoadListener = null;
      var onError = function onError2(reject) {
        return function(cause) {
          reject(new Error("Failed to load Stripe.js", {
            cause
          }));
        };
      };
      var onLoad = function onLoad2(resolve, reject) {
        return function() {
          if (window.Stripe) {
            resolve(window.Stripe);
          } else {
            reject(new Error("Stripe.js not available"));
          }
        };
      };
      var loadScript = function loadScript2(params) {
        if (stripePromise !== null) {
          return stripePromise;
        }
        var load = function load2() {
          return new Promise(function(resolve, reject) {
            if (typeof window === "undefined" || typeof document === "undefined") {
              resolve(null);
              return;
            }
            if (window.Stripe && params) {
              console.warn(EXISTING_SCRIPT_MESSAGE);
            }
            if (window.Stripe) {
              resolve(window.Stripe);
              return;
            }
            try {
              var script = findScript();
              if (script && params) {
                console.warn(EXISTING_SCRIPT_MESSAGE);
              } else if (!script) {
                script = injectScript(params);
              } else if (script && onLoadListener !== null && onErrorListener !== null) {
                var _script$parentNode;
                script.removeEventListener("load", onLoadListener);
                script.removeEventListener("error", onErrorListener);
                (_script$parentNode = script.parentNode) === null || _script$parentNode === void 0 ? void 0 : _script$parentNode.removeChild(script);
                script = injectScript(params);
              }
              onLoadListener = onLoad(resolve, reject);
              onErrorListener = onError(reject);
              script.addEventListener("load", onLoadListener);
              script.addEventListener("error", onErrorListener);
            } catch (error) {
              reject(error);
              return;
            }
          });
        };
        stripePromise = load()["catch"](function() {
          return load();
        })["catch"](function(error) {
          stripePromise = null;
          return Promise.reject(error);
        });
        return stripePromise;
      };
      var initStripe = function initStripe2(maybeStripe, args, startTime) {
        if (maybeStripe === null) {
          return null;
        }
        var pk = args[0];
        if (typeof pk !== "string") {
          throw new Error("Expected publishable key to be of type string, got type ".concat(_typeof(pk), " instead."));
        }
        var isTestKey = pk.match(/^pk_test/);
        var version = runtimeVersionToUrlVersion(maybeStripe.version);
        var expectedVersion = RELEASE_TRAIN;
        if (isTestKey && version !== expectedVersion) {
          console.warn("Stripe.js@".concat(version, " was loaded on the page, but @stripe/stripe-js@").concat("10.5.1", " expected Stripe.js@").concat(expectedVersion, ". This may result in unexpected behavior. For more information, see https://docs.stripe.com/sdks/stripejs-versioning"));
        }
        var stripe = maybeStripe.apply(void 0, args);
        registerWrapper(stripe, startTime);
        return stripe;
      };
      var validateLoadParams = function validateLoadParams2(params) {
        var errorMessage = "invalid load parameters; expected object of shape\n\n    {advancedFraudSignals: boolean}\n\nbut received\n\n    ".concat(JSON.stringify(params), "\n");
        if (params === null || _typeof(params) !== "object") {
          throw new Error(errorMessage);
        }
        if (Object.keys(params).length === 1 && typeof params.advancedFraudSignals === "boolean") {
          return params;
        }
        throw new Error(errorMessage);
      };
      var loadParams;
      var loadStripeCalled = false;
      var loadStripe = function loadStripe2() {
        for (var _len = arguments.length, args = new Array(_len), _key = 0; _key < _len; _key++) {
          args[_key] = arguments[_key];
        }
        loadStripeCalled = true;
        var startTime = Date.now();
        return loadScript(loadParams).then(function(maybeStripe) {
          return initStripe(maybeStripe, args, startTime);
        });
      };
      loadStripe.setLoadParameters = function(params) {
        if (loadStripeCalled && loadParams) {
          var validatedParams = validateLoadParams(params);
          var parameterKeys = Object.keys(validatedParams);
          var sameParameters = parameterKeys.reduce(function(previousValue, currentValue) {
            var _loadParams;
            return previousValue && params[currentValue] === ((_loadParams = loadParams) === null || _loadParams === void 0 ? void 0 : _loadParams[currentValue]);
          }, true);
          if (sameParameters) {
            return;
          }
        }
        if (loadStripeCalled) {
          throw new Error("You cannot change load parameters after calling loadStripe");
        }
        loadParams = validateLoadParams(params);
      };
      exports.loadStripe = loadStripe;
    }
  });

  // node_modules/@stripe/stripe-js/pure/index.js
  var require_pure4 = __commonJS({
    "node_modules/@stripe/stripe-js/pure/index.js"(exports, module) {
      module.exports = require_pure3();
    }
  });

  // frontend/stripe-loader.js
  var require_stripe_loader = __commonJS({
    "frontend/stripe-loader.js"() {
      var import_pure = __toESM(require_pure2());
      var import_pure2 = __toESM(require_pure4());
      window.QuickTasksStripe = { loadConnectAndInitialize: import_pure.loadConnectAndInitialize, loadStripe: import_pure2.loadStripe };
    }
  });
  require_stripe_loader();
})();
