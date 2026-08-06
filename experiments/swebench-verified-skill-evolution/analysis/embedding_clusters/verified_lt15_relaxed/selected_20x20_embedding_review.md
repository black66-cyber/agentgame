# SWE-bench Embedding 20x20 Proposal Review

Generated only from SWE-bench original task fields. Primary signals are `problem_statement` and gold `patch`; source area is secondary.

## Counts

- Train: 20
- Test: 20
- Pair groups: 9
- Train repos: `{"django/django": 9, "sympy/sympy": 2, "matplotlib/matplotlib": 4, "sphinx-doc/sphinx": 3, "pytest-dev/pytest": 2}`
- Test repos: `{"django/django": 9, "sympy/sympy": 2, "matplotlib/matplotlib": 4, "sphinx-doc/sphinx": 3, "pytest-dev/pytest": 2}`

## Selected Groups

### C01 | avg combined=0.786714 | avg patch=0.847635

- Source areas: `{"django/db/": 4}`
- Train: `django__django-11239`, `django__django-14315`
- Test: `django__django-15851`, `django__django-14376`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `django__django-11239` -> `django__django-15851` | 0.712 | 0.857 | 0.821 | Add support for postgresql client certificates and key to dbshell. Description This bug is very similar to the #28322 A common security procedure for DB access is to require mutual TLS for the DB connection. / dbshell additional parameters should be passed bef |
| `django__django-14315` -> `django__django-14376` | 0.572 | 0.812 | 0.744 | database client runshell doesn't respect os.environ values in some cases Description (last modified by Konstantin Alekseev) postgresql client returns empty dict instead of None for env as a result os.environ is not used and empty env passed to subprocess. Bug  |

#### Train Task Summaries

- `django__django-11239`: Add support for postgresql client certificates and key to dbshell. Description This bug is very similar to the #28322 A common security procedure for DB access is to require mutual TLS for the DB connection.
  - Files: django/db/backends/postgresql/client.py
  - Patch samples: `+ sslmode = conn_params.get('sslmode', '')` ; `+ sslrootcert = conn_params.get('sslrootcert', '')` ; `+ sslcert = conn_params.get('sslcert', '')` ; `+ sslkey = conn_params.get('sslkey', '')`
- `django__django-14315`: database client runshell doesn't respect os.environ values in some cases Description (last modified by Konstantin Alekseev) postgresql client returns empty dict instead of None for env as a result os.environ is not used and empty env passed to subprocess. Bug introduced in ​https://github.com/django/django/commit/bbe6fbb8768e8fb1aecb96d51c049d7ceaf802d3#diff-e98866ed4d445fbc94bb60bedffd5d8cf07af55dca6e8ffa4945931486efc3eeR23-R26 PR ​https://github.com/django/django/pull/14315
  - Files: django/db/backends/base/client.py, django/db/backends/postgresql/client.py
  - Patch samples: `- if env:` ; `- env = {**os.environ, **env}` ; `+ env = {**os.environ, **env} if env else None` ; `- return args, env`

#### Test Task Summaries

- `django__django-15851`: dbshell additional parameters should be passed before dbname on PostgreSQL. Description psql expects all options to proceed the database name, if provided.
  - Files: django/db/backends/postgresql/client.py
  - Patch samples: `- args.extend(parameters)` ; `+ args.extend(parameters)`
- `django__django-14376`: MySQL backend uses deprecated "db" and "passwd" kwargs. Description The "db" and "passwd" usage can be seen at ​https://github.com/django/django/blob/ca9872905559026af82000e46cde6f7dedc897b6/django/db/backends/mysql/base.py#L202-L205 in main.
  - Files: django/db/backends/mysql/base.py, django/db/backends/mysql/client.py
  - Patch samples: `- kwargs['db'] = settings_dict['NAME']` ; `- kwargs['passwd'] = settings_dict['PASSWORD']` ; `+ kwargs['database'] = settings_dict['NAME']` ; `+ kwargs['password'] = settings_dict['PASSWORD']`


### C02 | avg combined=0.768767 | avg patch=0.825268

- Source areas: `{"sympy/core/": 3}`
- Train: `sympy__sympy-12096`
- Test: `sympy__sympy-13372`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `sympy__sympy-12096` -> `sympy__sympy-13372` | 0.683 | 0.890 | 0.824 | evalf does not call _imp_ recursively Example from https://stackoverflow.com/questions/41818842/why-cant-i-evaluate-a-composition-of-implemented-functions-in-sympy-at-a-point: ``` >>> from sympy.utilities.lambdify import implemented_function >>> f = implemente |

#### Train Task Summaries

- `sympy__sympy-12096`: evalf does not call _imp_ recursively Example from https://stackoverflow.com/questions/41818842/why-cant-i-evaluate-a-composition-of-implemented-functions-in-sympy-at-a-point: ``` >>> from sympy.utilities.lambdify import implemented_function >>> f = implemented_function('f', lambda x: x ** 2) >>> g = implemented_function('g', lambda x: 2 * x) >>> print(f( 2 ).evalf()) 4.00000000000000 >>> print( g(2) .evalf()) 4.00000000000000 >>> print(f(g(2)).evalf()) f(g(2)) ``` The code for this is in `Function._eval_evalf`. It isn't calling evalf recursively on the return of `_imp_`.
  - Files: sympy/core/function.py
  - Patch samples: `- return Float(self._imp_(*self.args), prec)` ; `+ return Float(self._imp_(*[i.evalf(prec) for i in self.args]), prec)`

#### Test Task Summaries

- `sympy__sympy-13372`: UnboundLocalError in evalf ``` >>> Mul(x, Max(0, y), evaluate=False).evalf() x*Max(0, y) >>> Mul(Max(0, y), x, evaluate=False).evalf() Traceback (most recent call last): File "./sympy/core/evalf.py", line 1285, in evalf rf = evalf_table[x.func] KeyError: Max During handling of the above exception, another exception occurred: Traceback (most recent call last): File "<stdin>", line 1, in <module> File "./sympy/core/evalf.py", line 1394, in evalf result = evalf(self, prec + 4, options) File "./sympy/core/evalf.py", line 1286, in evalf r = rf(x, prec, options) File "./sympy/core/evalf.py", line 538, in evalf_mul arg = evalf(arg, prec, options) File "./sympy/core/evalf.py", line 1308, in evalf r 
[TRUNCATED]
  - Files: sympy/core/evalf.py
  - Patch samples: `+ else:` ; `+ raise NotImplementedError` ; `+ else:` ; `+ raise NotImplementedError`


### C03 | avg combined=0.726761 | avg patch=0.749261

- Source areas: `{"django/contrib/": 9, "django/forms/": 1}`
- Train: `django__django-13741`, `django__django-12308`, `django__django-14855`
- Test: `django__django-16139`, `django__django-13512`, `django__django-15467`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `django__django-13741` -> `django__django-16139` | 0.641 | 0.816 | 0.774 | Set disabled prop on ReadOnlyPasswordHashField Description Currently the django.contrib.auth.forms.UserChangeForm defines a clean_password method that returns the initial password value to prevent (accidental) changes to the password value. It is also document |
| `django__django-12308` -> `django__django-13512` | 0.681 | 0.916 | 0.760 | JSONField are not properly displayed in admin when they are readonly. Description JSONField values are displayed as dict when readonly in the admin. / Admin doesn't display properly unicode chars in JSONFields. Description (last modified by ZhaoQi99) >>> impor |
| `django__django-14855` -> `django__django-15467` | 0.582 | 0.754 | 0.722 | Wrong URL generated by get_admin_url for readonly field in custom Admin Site Description When a model containing a ForeignKey field is viewed (or edited) in a custom Admin Site, and that ForeignKey field is listed in readonly_fields, the url generated for the  |

#### Train Task Summaries

- `django__django-13741`: Set disabled prop on ReadOnlyPasswordHashField Description Currently the django.contrib.auth.forms.UserChangeForm defines a clean_password method that returns the initial password value to prevent (accidental) changes to the password value. It is also documented that custom forms for the User model need to define this method: ​https://docs.djangoproject.com/en/3.1/topics/auth/customizing/#a-full-example A while ago the forms.Field base class gained the ​disabled argument to: [disable] a form field using the disabled HTML attribute so that it won’t be editable by users.
  - Files: django/contrib/auth/forms.py
  - Patch samples: `- def bound_data(self, data, initial):` ; `- # Always return initial because the widget doesn't` ; `- # render an input field.` ; `- return initial`
- `django__django-12308`: JSONField are not properly displayed in admin when they are readonly. Description JSONField values are displayed as dict when readonly in the admin.
  - Files: django/contrib/admin/utils.py
  - Patch samples: `+ elif isinstance(field, models.JSONField) and value:` ; `+ try:` ; `+ return field.get_prep_value(value)` ; `+ except TypeError:`
- `django__django-14855`: Wrong URL generated by get_admin_url for readonly field in custom Admin Site Description When a model containing a ForeignKey field is viewed (or edited) in a custom Admin Site, and that ForeignKey field is listed in readonly_fields, the url generated for the link is /admin/... instead of /custom-admin/....
  - Files: django/contrib/admin/helpers.py
  - Patch samples: `- url = reverse(url_name, args=[quote(remote_obj.pk)])` ; `+ url = reverse(` ; `+ url_name,` ; `+ args=[quote(remote_obj.pk)],`

#### Test Task Summaries

- `django__django-16139`: Accessing UserAdmin via to_field leads to link to PasswordResetForm being broken (404) Description (last modified by Simon Kern) Accessing the UserAdmin via another model's Admin that has a reference to User (with to_field set, e.g., to_field="uuid") leads to the UserAdmin being accessed via an url that looks similar to this one: .../user/22222222-3333-4444-5555-666677778888/change/?_to_field=uuid However the underlying form looks like this: Code highlighting: class UserChangeForm(forms.ModelForm): password = ReadOnlyPasswordHashField( label=_("Password"), help_text=_( "Raw passwords are not stored, so there is no way to see this " "user’s password, but you can change the password using " '<
[TRUNCATED]
  - Files: django/contrib/auth/forms.py
  - Patch samples: `- password.help_text = password.help_text.format("../password/")` ; `+ password.help_text = password.help_text.format(` ; `+ f"../../{self.instance.pk}/password/"` ; `+ )`
- `django__django-13512`: Admin doesn't display properly unicode chars in JSONFields. Description (last modified by ZhaoQi99) >>> import json >>> print json.dumps('中国') "\u4e2d\u56fd" json.dumps use ASCII encoding by default when serializing Chinese.
  - Files: django/contrib/admin/utils.py, django/forms/fields.py
  - Patch samples: `+ import json` ; `- return field.get_prep_value(value)` ; `+ return json.dumps(value, ensure_ascii=False, cls=field.encoder)` ; `- return json.dumps(value, cls=self.encoder)`
- `django__django-15467`: ModelAdmin with defined radio_fields override empty_label Description ModelAdmin drops my "empty_label" and set "default_empty_label". For example: class MyModelAdmin(ModelAdmin): radio_fields = 'myfield', def formfield_for_foreignkey(self, db_field, *args, **kwargs): if db_field.name == 'myfield': kwargs['empty_label'] = "I WANT TO SET MY OWN EMPTY LABEL" return super().formfield_for_foreignkey(db_field, *args, **kwargs) You get never the "I WANT TO SET MY OWN EMPTY LABEL" How to fix it: In django\contrib\admin\options.py, row 234: kwargs['empty_label'] = _('None') if db_field.blank else None Should be changed on: kwargs['empty_label'] = (kwargs.get('empty_label') or _('None')) if db_field.
[TRUNCATED]
  - Files: django/contrib/admin/options.py
  - Patch samples: `- kwargs["empty_label"] = _("None") if db_field.blank else None` ; `+ kwargs["empty_label"] = (` ; `+ kwargs.get("empty_label", _("None")) if db_field.blank else None` ; `+ )`


### C04 | avg combined=0.721359 | avg patch=0.745295

- Source areas: `{"django/db/": 30, "django/template/": 1, "django/forms/": 10}`
- Train: `django__django-15104`, `django__django-12125`, `django__django-11555`, `django__django-10880`
- Test: `django__django-15380`, `django__django-17087`, `django__django-11820`, `django__django-11603`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `django__django-15104` -> `django__django-15380` | 0.752 | 0.879 | 0.846 | KeyError with migration autodetector and FK field with hardcoded reference Description Hi, I encountered this issue on an old Django project (probably 10 years old) with tons of models and probably a lot of questionable design decisions. The symptom is that ru |
| `django__django-12125` -> `django__django-17087` | 0.684 | 0.930 | 0.842 | makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrati |
| `django__django-11555` -> `django__django-11820` | 0.734 | 0.831 | 0.818 | order_by() a parent model crash when Meta.ordering contains expressions. Description (last modified by Jonny Fuller) Hi friends, During testing I discovered a strange bug when using a query expression for ordering during multi-table inheritance. / models.E015  |
| `django__django-10880` -> `django__django-11603` | 0.627 | 0.896 | 0.804 | Query syntax error with condition and distinct combination Description A Count annotation containing both a Case condition and a distinct=True param produces a query error on Django 2.2 (whatever the db backend). A space is missing at least (... / Add DISTINCT |

#### Train Task Summaries

- `django__django-15104`: KeyError with migration autodetector and FK field with hardcoded reference Description Hi, I encountered this issue on an old Django project (probably 10 years old) with tons of models and probably a lot of questionable design decisions. The symptom is that running our test suite in verbose mode doesn't work: $ python manage.py test -v 2 Creating test database for alias 'default' ('test_project')...
  - Files: django/db/migrations/autodetector.py
  - Patch samples: `- del deconstruction[2]['to']` ; `+ deconstruction[2].pop('to', None)`
- `django__django-12125`: makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrations, a migrations file is created which refers to the inner class as if it were a top-level class of the module it is in. To reproduce, create the following as your model: class Outer(object): class Inner(models.CharField): pass class A(models.Model): field = Outer.Inner(max_length=20) After running manage.py makemigrations, the generated migrations file contains the following: migrations.CreateModel( name='A', fields=[ ('id', models.Au
[TRUNCATED]
  - Files: django/db/migrations/serializer.py
  - Patch samples: `- return "%s.%s" % (module, self.value.__name__), {"import %s" % module}` ; `+ return "%s.%s" % (module, self.value.__qualname__), {"import %s" % module}`
- `django__django-11555`: order_by() a parent model crash when Meta.ordering contains expressions. Description (last modified by Jonny Fuller) Hi friends, During testing I discovered a strange bug when using a query expression for ordering during multi-table inheritance.
  - Files: django/db/models/sql/compiler.py
  - Patch samples: `+ if isinstance(item, OrderBy):` ; `+ results.append((item, False))` ; `+ continue`
- `django__django-10880`: Query syntax error with condition and distinct combination Description A Count annotation containing both a Case condition and a distinct=True param produces a query error on Django 2.2 (whatever the db backend). A space is missing at least (...
  - Files: django/db/models/aggregates.py
  - Patch samples: `- extra_context['distinct'] = 'DISTINCT' if self.distinct else ''` ; `+ extra_context['distinct'] = 'DISTINCT ' if self.distinct else ''`

#### Test Task Summaries

- `django__django-15380`: Migration autodetector crashes when renaming a model and field. Description Migration autodetector crashes when renaming a model and field in a single step: $ python manage.py makemigrations Did you rename the test_one.MyModel model to MyModel2?
  - Files: django/db/migrations/autodetector.py
  - Patch samples: `- new_model_state = self.to_state.models[app_label, old_model_name]` ; `+ new_model_state = self.to_state.models[app_label, model_name]`
- `django__django-17087`: Class methods from nested classes cannot be used as Field.default. Description (last modified by Mariusz Felisiak) Given the following model: class Profile(models.Model): class Capability(models.TextChoices): BASIC = ("BASIC", "Basic") PROFESSIONAL = ("PROFESSIONAL", "Professional") @classmethod def default(cls) -> list[str]: return [cls.BASIC] capabilities = ArrayField( models.CharField(choices=Capability.choices, max_length=30, blank=True), null=True, default=Capability.default ) The resulting migration contained the following: # ...
  - Files: django/db/migrations/serializer.py
  - Patch samples: `- return "%s.%s.%s" % (module, klass.__name__, self.value.__name__), {` ; `+ return "%s.%s.%s" % (module, klass.__qualname__, self.value.__name__), {`
- `django__django-11820`: models.E015 is raised when Meta.ordering contains "pk" of a related field. Description models.E015 is raised when Meta.ordering contains __pk of a related field, e.g.: test_app.SomeModel: (models.E015) 'ordering' refers to the nonexistent field, related field, or lookup 'option__pk'.
  - Files: django/db/models/base.py
  - Patch samples: `- fld = _cls._meta.get_field(part)` ; `+ # pk is an alias that won't be found by opts.get_field.` ; `+ if part == 'pk':` ; `+ fld = _cls._meta.pk`
- `django__django-11603`: Add DISTINCT support for Avg and Sum aggregates. Description As an extension of #28658, aggregates should be supported for other general aggregates such as Avg and Sum.
  - Files: django/db/models/aggregates.py
  - Patch samples: `+ allow_distinct = True` ; `+ allow_distinct = True`


### C05 | avg combined=0.719248 | avg patch=0.723642

- Source areas: `{"lib/matplotlib/": 6}`
- Train: `matplotlib__matplotlib-13989`, `matplotlib__matplotlib-20676`, `matplotlib__matplotlib-22719`
- Test: `matplotlib__matplotlib-24177`, `matplotlib__matplotlib-26208`, `matplotlib__matplotlib-24149`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `matplotlib__matplotlib-13989` -> `matplotlib__matplotlib-24177` | 0.755 | 0.722 | 0.777 | hist() no longer respects range=... when density=True <!--To help us understand and resolve your issue, please fill out the form to the best of your ability.--> <!--You can feel free to delete the sections that do not apply.--> ### Bug report **Bug summary** < |
| `matplotlib__matplotlib-20676` -> `matplotlib__matplotlib-26208` | 0.604 | 0.741 | 0.725 | interactive SpanSelector incorrectly forces axes limits to include 0 <!--To help us understand and resolve your issue, please fill out the form to the best of your ability.--> <!--You can feel free to delete the sections that do not apply.--> ### Bug report ** |
| `matplotlib__matplotlib-22719` -> `matplotlib__matplotlib-24149` | 0.569 | 0.706 | 0.695 | [Bug]: Confusing deprecation warning when empty data passed to axis with category units ### Bug summary I'm seeing a `MatplotlibDeprecationWarning` when using calling axes methods on empty data structures for axes that are using string unit converters. I think |

#### Train Task Summaries

- `matplotlib__matplotlib-13989`: hist() no longer respects range=... when density=True <!--To help us understand and resolve your issue, please fill out the form to the best of your ability.--> <!--You can feel free to delete the sections that do not apply.--> ### Bug report **Bug summary** <!--A short 1-2 sentences that succinctly describes the bug--> **Code for reproduction** <!--A minimum code snippet required to reproduce the bug.
  - Files: lib/matplotlib/axes/_axes.py
  - Patch samples: `- hist_kwargs = dict(density=density)` ; `+ hist_kwargs['density'] = density`
- `matplotlib__matplotlib-20676`: interactive SpanSelector incorrectly forces axes limits to include 0 <!--To help us understand and resolve your issue, please fill out the form to the best of your ability.--> <!--You can feel free to delete the sections that do not apply.--> ### Bug report **Bug summary** **Code for reproduction** <!--A minimum code snippet required to reproduce the bug. Please make sure to minimize the number of dependencies required, and provide any necessary plotted data.
  - Files: lib/matplotlib/widgets.py
  - Patch samples: `- self._edge_handles = ToolLineHandles(self.ax, self.extents,` ; `+ # Define initial position using the axis bounds to keep the same bounds` ; `+ if self.direction == 'horizontal':` ; `+ positions = self.ax.get_xbound()`
- `matplotlib__matplotlib-22719`: [Bug]: Confusing deprecation warning when empty data passed to axis with category units ### Bug summary I'm seeing a `MatplotlibDeprecationWarning` when using calling axes methods on empty data structures for axes that are using string unit converters. I think this is either a false alarm or a non-actionable warning.
  - Files: lib/matplotlib/category.py
  - Patch samples: `- if is_numlike:` ; `+ if values.size and is_numlike:` ; `- if convertible:` ; `+ if data.size and convertible:`

#### Test Task Summaries

- `matplotlib__matplotlib-24177`: [Bug]: ax.hist density not auto-scaled when using histtype='step' ### Bug summary I need to plot a histogram of some data (generated by `numpy.save` in binary format) from my work using the `matplotlib.axes.Axes.hist` function. I noted that the histogram's density axis (when setting `density=True`) is not automatically adjusted to fit the whole histogram.
  - Files: lib/matplotlib/axes/_base.py
  - Patch samples: `- for curve, code in p.iter_bezier():` ; `+ for curve, code in p.iter_bezier(simplify=False):`
- `matplotlib__matplotlib-26208`: [Bug]: dataLims get replaced by inf for charts with twinx if ax1 is a stackplot ### Bug summary Bringing this over from Discourse https://discourse.matplotlib.org/t/datalims-get-replaced-by-inf-for-charts-with-twinx-if-ax1-is-a-stackplot/23887. In Matplotlib 3.4.0 and later versions, when using twin x-axis (two-y-axis charts), the data limits (dataLims) of the first axis (ax1) get changed to ±inf when plotting a stackplot on the second axis (ax2), which is unexpected.
  - Files: lib/matplotlib/axes/_base.py
  - Patch samples: `+ ax2.xaxis.units = self.xaxis.units` ; `+ ax2.yaxis.units = self.yaxis.units`
- `matplotlib__matplotlib-24149`: [Bug]: ax.bar raises for all-nan data on matplotlib 3.6.1 ### Bug summary `ax.bar` raises an exception in 3.6.1 when passed only nan data. This irrevocably breaks seaborn's histogram function (which draws and then removes a "phantom" bar to trip the color cycle).
  - Files: lib/matplotlib/axes/_axes.py
  - Patch samples: `+ except StopIteration:` ; `+ # this means we found no finite element, fall back to first` ; `+ # element unconditionally` ; `+ x0 = cbook.safe_first_element(x0)`


### C06 | avg combined=0.715983 | avg patch=0.737758

- Source areas: `{"sympy/printing/": 4}`
- Train: `sympy__sympy-18763`
- Test: `sympy__sympy-20916`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `sympy__sympy-18763` -> `sympy__sympy-20916` | 0.616 | 0.768 | 0.742 | Incorrect parenthesizing of Subs Here is an example. ```python >>> from sympy import Subs >>> from sympy.abc import x,y >>> 3*Subs(-x+y, (x,),(1,)) ``` LaTeX printing of this gives: ```python '3 \\left. / pprint unicode does not format subscripts on Greek lett |

#### Train Task Summaries

- `sympy__sympy-18763`: Incorrect parenthesizing of Subs Here is an example. ```python >>> from sympy import Subs >>> from sympy.abc import x,y >>> 3*Subs(-x+y, (x,),(1,)) ``` LaTeX printing of this gives: ```python '3 \\left.
  - Files: sympy/printing/latex.py
  - Patch samples: `- return r'\left. %s \right|_{\substack{ %s }}' % (latex_expr,` ; `+ return r'\left. \left(%s\right) \right|_{\substack{ %s }}' % (latex_expr,`

#### Test Task Summaries

- `sympy__sympy-20916`: pprint unicode does not format subscripts on Greek letters Good: [ -t₀⋅w₀ -t₁⋅w₀ -t₂⋅w₀] Bad: [ -t₀⋅ω0 -t₁⋅ω0 -t₂⋅ω0]
  - Files: sympy/printing/conventions.py
  - Patch samples: `- _name_with_digits_p = re.compile(r'^([a-zA-Z]+)([0-9]+)$')` ; `+ _name_with_digits_p = re.compile(r'^([^\W\d_]+)(\d+)$', re.U)` ; `- # make a little exception when a name ends with digits, i.e. treat them` ; `+ # Make a little exception when a name ends with digits, i.e. treat them`


### C07 | avg combined=0.711692 | avg patch=0.702815

- Source areas: `{"lib/matplotlib/": 4}`
- Train: `matplotlib__matplotlib-25311`
- Test: `matplotlib__matplotlib-25332`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `matplotlib__matplotlib-25311` -> `matplotlib__matplotlib-25332` | 0.704 | 0.712 | 0.752 | [Bug]: Unable to pickle figure with draggable legend ### Bug summary I am unable to pickle figure with draggable legend. Same error comes for draggable annotations. / [Bug]: Unable to pickle figure with aligned labels ### Bug summary Unable to pickle figure af |

#### Train Task Summaries

- `matplotlib__matplotlib-25311`: [Bug]: Unable to pickle figure with draggable legend ### Bug summary I am unable to pickle figure with draggable legend. Same error comes for draggable annotations.
  - Files: lib/matplotlib/offsetbox.py
  - Patch samples: `- self.canvas = self.ref_artist.figure.canvas` ; `+ # A property, not an attribute, to maintain picklability.` ; `+ canvas = property(lambda self: self.ref_artist.figure.canvas)`

#### Test Task Summaries

- `matplotlib__matplotlib-25332`: [Bug]: Unable to pickle figure with aligned labels ### Bug summary Unable to pickle figure after calling `align_labels()` ### Code for reproduction ```python import matplotlib.pyplot as plt import pickle fig = plt.figure() ax1 = fig.add_subplot(211) ax2 = fig.add_subplot(212) time=[0,1,2,3,4] speed=[40000,4300,4500,4700,4800] acc=[10,11,12,13,14] ax1.plot(time,speed) ax1.set_ylabel('speed') ax2.plot(time,acc) ax2.set_ylabel('acc') fig.align_labels() ##pickling works after removing this line pickle.dumps(fig) plt.show() ``` ### Actual outcome ``` align.py", line 16 pickle.dumps(fig) TypeError: cannot pickle 'weakref.ReferenceType' object ``` ### Expected outcome Pickling successful ### Additi
[TRUNCATED]
  - Files: lib/matplotlib/cbook.py
  - Patch samples: `+ def __getstate__(self):` ; `+ return {` ; `+ **vars(self),` ; `+ # Convert weak refs to strong ones.`


### C08 | avg combined=0.710781 | avg patch=0.798752

- Source areas: `{"sphinx/ext/": 3, "sphinx/domains/": 4, "sphinx/pycode/": 2}`
- Train: `sphinx-doc__sphinx-10449`, `sphinx-doc__sphinx-9591`, `sphinx-doc__sphinx-7462`
- Test: `sphinx-doc__sphinx-8459`, `sphinx-doc__sphinx-9698`, `sphinx-doc__sphinx-9367`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `sphinx-doc__sphinx-10449` -> `sphinx-doc__sphinx-8459` | 0.684 | 0.850 | 0.806 | `autodoc_typehints = "description"` causes autoclass to put a return type ### Describe the bug Using the `autodoc_typehints = "description"` option causes Sphinx's `autoclass` to include the class's "return type" for code such as this: ```py class Square: """A |
| `sphinx-doc__sphinx-9591` -> `sphinx-doc__sphinx-9698` | 0.665 | 0.774 | 0.764 | Cross-references don't work in property's type annotations ### Describe the bug A documented type in property's type annotation does not get cross-referenced: ```py from typing import Optional class Point: """ A class representing a point. Attributes: x: Posit |
| `sphinx-doc__sphinx-7462` -> `sphinx-doc__sphinx-9367` | 0.609 | 0.917 | 0.731 | `IndexError: pop from empty list` for empty tuple type annotation **Describe the bug** Following notation for empty tuple from [this mypy issue](https://github.com/python/mypy/issues/4211) like ```python from typing import Tuple def foo() -> Tuple[()]: """Samp |

#### Train Task Summaries

- `sphinx-doc__sphinx-10449`: `autodoc_typehints = "description"` causes autoclass to put a return type ### Describe the bug Using the `autodoc_typehints = "description"` option causes Sphinx's `autoclass` to include the class's "return type" for code such as this: ```py class Square: """A class representing a square figure.""" def __init__(self, width: int, height: int) -> None: self.width = width self.height = height ``` ### How to Reproduce <details> <summary>Old repro, the repository no longer exists</summary> ``` $ git clone https://github.com/jack1142/sphinx-issue-9575 $ cd sphinx-issue-9575 $ pip install sphinx $ cd docs $ make html $ # open _build/html/index.html and see the issue ``` </details> 1. Create a folde
[TRUNCATED]
  - Files: sphinx/ext/autodoc/typehints.py
  - Patch samples: `- modify_field_list(field_list, annotations[fullname])` ; `+ if objtype == 'class':` ; `+ modify_field_list(field_list, annotations[fullname], suppress_rtype=True)` ; `+ else:`
- `sphinx-doc__sphinx-9591`: Cross-references don't work in property's type annotations ### Describe the bug A documented type in property's type annotation does not get cross-referenced: ```py from typing import Optional class Point: """ A class representing a point. Attributes: x: Position X.
  - Files: sphinx/domains/python.py
  - Patch samples: `- signode += addnodes.desc_annotation(typ, ': ' + typ)` ; `+ annotations = _parse_annotation(typ, self.env)` ; `+ signode += addnodes.desc_annotation(typ, '', nodes.Text(': '), *annotations)`
- `sphinx-doc__sphinx-7462`: `IndexError: pop from empty list` for empty tuple type annotation **Describe the bug** Following notation for empty tuple from [this mypy issue](https://github.com/python/mypy/issues/4211) like ```python from typing import Tuple def foo() -> Tuple[()]: """Sample text.""" return () ``` I get ```bash File "\path\to\site-packages\sphinx\domains\python.py", line 112, in unparse result.pop() IndexError: pop from empty list ``` **To Reproduce** Steps to reproduce the behavior: 1. Write contents of snippet to module and set it to be explorable by sphinx.
  - Files: sphinx/domains/python.py, sphinx/pycode/ast.py
  - Patch samples: `- result = []` ; `- for elem in node.elts:` ; `- result.extend(unparse(elem))` ; `- result.append(addnodes.desc_sig_punctuation('', ', '))`

#### Test Task Summaries

- `sphinx-doc__sphinx-8459`: autodoc_type_aliases doesn't work when autodoc_typehints is set to "description" **Describe the bug** autodoc_type_aliases doesn't work when autodoc_typehints is set to "description". **To Reproduce** types.py ```python from __future__ import annotations from typing import Any, Dict JSONObject = Dict[str, Any] def sphinx_doc(data: JSONObject) -> JSONObject: """Does it work.
  - Files: sphinx/ext/autodoc/typehints.py
  - Patch samples: `- sig = inspect.signature(obj)` ; `+ sig = inspect.signature(obj, type_aliases=app.config.autodoc_type_aliases)`
- `sphinx-doc__sphinx-9698`: An index entry with parens was registered for `py:method` directive with `:property:` option ### Describe the bug An index entry with parens was registered for `py:method` directive with `:property:` option. It should not have parens.
  - Files: sphinx/domains/python.py
  - Patch samples: `- return _('%s() (%s property)') % (methname, clsname)` ; `+ return _('%s (%s property)') % (methname, clsname)`
- `sphinx-doc__sphinx-9367`: 1-element tuple rendered incorrectly **Describe the bug** This is a followup to #7964 which has been addressed in #8265. However the special case of a 1-element tuple is still not handled correctly.
  - Files: sphinx/pycode/ast.py
  - Patch samples: `- if node.elts:` ; `- return "(" + ", ".join(self.visit(e) for e in node.elts) + ")"` ; `- else:` ; `+ if len(node.elts) == 0:`


### C09 | avg combined=0.703745 | avg patch=0.715623

- Source areas: `{"src/_pytest/": 7}`
- Train: `pytest-dev__pytest-5262`, `pytest-dev__pytest-6202`
- Test: `pytest-dev__pytest-7521`, `pytest-dev__pytest-7432`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `pytest-dev__pytest-5262` -> `pytest-dev__pytest-7521` | 0.611 | 0.817 | 0.762 | _pytest.capture.EncodedFile mode should not include `b` (binary) <!-- Thanks for submitting an issue! Here's a quick checklist for what to provide: --> - [x] a detailed description of the bug or suggestion Exception when youtube-dl logs to pytest captured outp |
| `pytest-dev__pytest-6202` -> `pytest-dev__pytest-7432` | 0.572 | 0.762 | 0.722 | '.[' replaced with '[' in the headline shown of the test report ``` bug.py F [100%] =================================== FAILURES =================================== _________________________________ test_boo[.[] _________________________________ a = '..[' @pyt |

#### Train Task Summaries

- `pytest-dev__pytest-5262`: _pytest.capture.EncodedFile mode should not include `b` (binary) <!-- Thanks for submitting an issue! Here's a quick checklist for what to provide: --> - [x] a detailed description of the bug or suggestion Exception when youtube-dl logs to pytest captured output.
  - Files: src/_pytest/capture.py
  - Patch samples: `+ @property` ; `+ def mode(self):` ; `+ return self.buffer.mode.replace("b", "")`
- `pytest-dev__pytest-6202`: '.[' replaced with '[' in the headline shown of the test report ``` bug.py F [100%] =================================== FAILURES =================================== _________________________________ test_boo[.[] _________________________________ a = '..[' @pytest.mark.parametrize("a",["..["]) def test_boo(a): > assert 0 E assert 0 bug.py:6: AssertionError ============================== 1 failed in 0.06s =============================== ``` The `"test_boo[..[]"` replaced with `"test_boo[.[]"` in the headline shown with long report output. **The same problem also causing the vscode-python test discovery error.** ## What causing the problem I trace back the source code.
  - Files: src/_pytest/python.py
  - Patch samples: `- s = ".".join(parts)` ; `- return s.replace(".[", "[")` ; `+ return ".".join(parts)`

#### Test Task Summaries

- `pytest-dev__pytest-7521`: pytest 6.0.0rc1: capfd.readouterr() converts \r to \n I am testing pytest 6.0.0rc1 with Fedora packages. This is the first failure I get, from borgbackup 1.1.13.
  - Files: src/_pytest/capture.py
  - Patch samples: `+ newline="",`
- `pytest-dev__pytest-7432`: skipping: --runxfail breaks pytest.mark.skip location reporting pytest versions: 5.4.x, current master When `@pytest.mark.skip`/`skipif` marks are used to skip a test, for example ```py import pytest @pytest.mark.skip def test_skip_location() -> None: assert 0 ``` the expected skip location reported should point to the item itself, and this is indeed what happens when running with `pytest -rs`: ``` SKIPPED [1] test_it.py:3: unconditional skip ``` However, adding `pytest -rs --runxfail` breaks this: ``` SKIPPED [1] src/_pytest/skipping.py:238: unconditional skip ``` The `--runxfail` is only about xfail and should not affect this at all. --- Hint: the bug is in `src/_pytest/skipping.py`, the `
[TRUNCATED]
  - Files: src/_pytest/skipping.py
  - Patch samples: `- elif (` ; `+ if (`
