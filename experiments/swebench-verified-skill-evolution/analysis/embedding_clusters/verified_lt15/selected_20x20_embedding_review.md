# SWE-bench Embedding 20x20 Proposal Review

Generated only from SWE-bench original task fields. Primary signals are `problem_statement` and gold `patch`; source area is secondary.

## Counts

- Train: 2
- Test: 4
- Pair groups: 1
- Train repos: `{"django/django": 2}`
- Test repos: `{"django/django": 4}`

## Selected Groups

### C01 | avg combined=0.796817 | avg patch=0.818307

- Source areas: `{"django/db/": 6}`
- Train: `django__django-15104`, `django__django-12125`
- Test: `django__django-15380`, `django__django-17087`, `django__django-14580`, `django__django-13112`

| Pair | Problem | Patch | Combined | Evidence |
| --- | ---: | ---: | ---: | --- |
| `django__django-15104` -> `django__django-15380` | 0.752 | 0.879 | 0.846 | KeyError with migration autodetector and FK field with hardcoded reference Description Hi, I encountered this issue on an old Django project (probably 10 years old) with tons of models and probably a lot of questionable design decisions. The symptom is that ru |
| `django__django-12125` -> `django__django-15380` | 0.670 | 0.748 | 0.754 | makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrati |
| `django__django-12125` -> `django__django-17087` | 0.684 | 0.930 | 0.842 | makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrati |
| `django__django-12125` -> `django__django-14580` | 0.727 | 0.853 | 0.824 | makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrati |
| `django__django-12125` -> `django__django-13112` | 0.661 | 0.745 | 0.749 | makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrati |

#### Train Task Summaries

- `django__django-15104`: KeyError with migration autodetector and FK field with hardcoded reference Description Hi, I encountered this issue on an old Django project (probably 10 years old) with tons of models and probably a lot of questionable design decisions. The symptom is that running our test suite in verbose mode doesn't work: $ python manage.py test -v 2 Creating test database for alias 'default' ('test_project')...
  - Files: django/db/migrations/autodetector.py
  - Patch samples: `- del deconstruction[2]['to']` ; `+ deconstruction[2].pop('to', None)`
- `django__django-12125`: makemigrations produces incorrect path for inner classes Description When you define a subclass from django.db.models.Field as an inner class of some other class, and use this field inside a django.db.models.Model class, then when you run manage.py makemigrations, a migrations file is created which refers to the inner class as if it were a top-level class of the module it is in. To reproduce, create the following as your model: class Outer(object): class Inner(models.CharField): pass class A(models.Model): field = Outer.Inner(max_length=20) After running manage.py makemigrations, the generated migrations file contains the following: migrations.CreateModel( name='A', fields=[ ('id', models.Au
[TRUNCATED]
  - Files: django/db/migrations/serializer.py
  - Patch samples: `- return "%s.%s" % (module, self.value.__name__), {"import %s" % module}` ; `+ return "%s.%s" % (module, self.value.__qualname__), {"import %s" % module}`

#### Test Task Summaries

- `django__django-15380`: Migration autodetector crashes when renaming a model and field. Description Migration autodetector crashes when renaming a model and field in a single step: $ python manage.py makemigrations Did you rename the test_one.MyModel model to MyModel2?
  - Files: django/db/migrations/autodetector.py
  - Patch samples: `- new_model_state = self.to_state.models[app_label, old_model_name]` ; `+ new_model_state = self.to_state.models[app_label, model_name]`
- `django__django-17087`: Class methods from nested classes cannot be used as Field.default. Description (last modified by Mariusz Felisiak) Given the following model: class Profile(models.Model): class Capability(models.TextChoices): BASIC = ("BASIC", "Basic") PROFESSIONAL = ("PROFESSIONAL", "Professional") @classmethod def default(cls) -> list[str]: return [cls.BASIC] capabilities = ArrayField( models.CharField(choices=Capability.choices, max_length=30, blank=True), null=True, default=Capability.default ) The resulting migration contained the following: # ...
  - Files: django/db/migrations/serializer.py
  - Patch samples: `- return "%s.%s.%s" % (module, klass.__name__, self.value.__name__), {` ; `+ return "%s.%s.%s" % (module, klass.__qualname__, self.value.__name__), {`
- `django__django-14580`: Missing import statement in generated migration (NameError: name 'models' is not defined) Description I found a bug in Django's latest release: 3.2.4. Given the following contents of models.py: from django.db import models class MyField(models.TextField): pass class MyBaseModel(models.Model): class Meta: abstract = True class MyMixin: pass class MyModel(MyMixin, MyBaseModel): name = MyField(primary_key=True) The makemigrations command will generate the following migration file: # Generated by Django 3.2.4 on 2021-06-30 19:13 import app.models from django.db import migrations class Migration(migrations.Migration): initial = True dependencies = [ ] operations = [ migrations.CreateModel( name='
[TRUNCATED]
  - Files: django/db/migrations/serializer.py
  - Patch samples: `- (models.Model, "models.Model", []),` ; `+ (models.Model, "models.Model", ['from django.db import models']),`
- `django__django-13112`: makemigrations crashes for ForeignKey with mixed-case app name. Description When i run "python3 manage.py migrate" on Django 3.1b1 shows me that error (Please, note that the code works well in 3.0) ValueError: The field DJ_RegLogin.Content.category was declared with a lazy reference to 'dj_reglogin.category', but app 'dj_reglogin' isn't installed.
  - Files: django/db/models/fields/related.py
  - Patch samples: `- kwargs['to'] = self.remote_field.model.lower()` ; `+ if '.' in self.remote_field.model:` ; `+ app_label, model_name = self.remote_field.model.split('.')` ; `+ kwargs['to'] = '%s.%s' % (app_label, model_name.lower())`
